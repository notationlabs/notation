// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { GetMaintenanceWindowOutput } from "@notation/blueprints-aws-ssm";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";
import { readTags, writeTags } from "./tags";

export type SystemsManagerMaintenanceWindowKey = { WindowId: string };

export type SystemsManagerMaintenanceWindowParams = {
  Name: string;
  Description?: string;
  Schedule: string;
  ScheduleTimezone?: string;
  ScheduleOffset?: number;
  StartDate?: string;
  EndDate?: string;
  Duration: number;
  Cutoff: number;
  AllowUnassociatedTargets: boolean;
  Tags?: Tags;
};

export type SystemsManagerMaintenanceWindowSchema = {
  Key: SystemsManagerMaintenanceWindowKey;
  CreateParams: SystemsManagerMaintenanceWindowParams;
  UpdateParams: SystemsManagerMaintenanceWindowParams;
  ReadResult: {};
};

const systemsManagerMaintenanceWindow =
  resource<SystemsManagerMaintenanceWindowSchema>({
    type: "aws/ssm/SystemsManagerMaintenanceWindow",
    provider: "@notation/aws/resources/ssm",
    deletes: "registered targets and tasks",
    untested: true,
  });

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));

const systemsManagerMaintenanceWindowSchema =
  systemsManagerMaintenanceWindow.defineSchema({
    WindowId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    Name: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9_\-.]{3,128}$/,
          "Expected 3 to 128 letters, digits and _ - .",
        ),
      ),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: text(128),
    },
    /** A cron or rate expression. */
    Schedule: {
      propertyType: "param",
      presence: "required",
      value: text(256),
    },
    /** An IANA time zone, such as `Europe/London`. */
    ScheduleTimezone: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The days to wait after the date of a cron expression. */
    ScheduleOffset: {
      propertyType: "param",
      presence: "optional",
      value: wholeNumber(1, 6),
    },
    /** The ISO 8601 date and time from which the window is active. */
    StartDate: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The ISO 8601 date and time after which the window is inactive. */
    EndDate: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The length of the window in hours. */
    Duration: {
      propertyType: "param",
      presence: "required",
      value: wholeNumber(1, 24),
    },
    /** The hours before the end at which the window starts no more tasks. */
    Cutoff: {
      propertyType: "param",
      presence: "required",
      value: wholeNumber(0, 23),
    },
    /** Whether a task can run on nodes that aren't registered as targets. */
    AllowUnassociatedTargets: {
      propertyType: "param",
      presence: "required",
      value: v.boolean(),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      value: tagsValue,
      default: {},
    },
  } as const);

/**
 * Untested. Replacement is disabled. A schedule on which Systems Manager can
 * run tasks on managed nodes. Delete also removes the window's targets and
 * tasks.
 *
 * Follows the blueprint `aws/ssm/maintenance-window` at version 1.0.0.
 */
export const SystemsManagerMaintenanceWindow =
  systemsManagerMaintenanceWindowSchema.defineOperations({
    create: async (params) => {
      try {
        const { WindowId } =
          await systemsManagerClient().createMaintenanceWindow({
            ...windowRequest(params),
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        if (!WindowId) {
          throw new Error(
            "Create did not return WindowId. Check Systems Manager before retrying.",
          );
        }
        return { WindowId };
      } catch (error) {
        throw mapToStandardCreateError(error, { known: knownError(error) });
      }
    },

    read: async ({ WindowId }) => {
      const window = await getWindow(WindowId);
      return {
        WindowId,
        Name: window.Name,
        Schedule: window.Schedule,
        ...optionalSettings(window),
        Duration: window.Duration,
        Cutoff: window.Cutoff,
        AllowUnassociatedTargets: window.AllowUnassociatedTargets,
        Tags: await readTags("MaintenanceWindow", WindowId),
      };
    },

    update: async ({ WindowId }, patch, params) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        // Replace clears the fields that the request leaves out. Create can't
        // set Enabled, so deploy doesn't manage it, and keeps its value.
        const live = await getWindow(WindowId);
        const takesOffset = WEEKDAY_OF_MONTH.test(params.Schedule);
        const unset = unsetSettings(patch, params, optionalSettings(live), [
          "Description",
          "ScheduleTimezone",
          ...(takesOffset ? (["ScheduleOffset"] as const) : []),
          "StartDate",
          "EndDate",
        ]);
        try {
          await systemsManagerClient().updateMaintenanceWindow({
            WindowId,
            ...windowRequest({ ...params, ...unset }),
            Enabled: live.Enabled,
            Replace: true,
          });
        } catch (error) {
          throw explainUnsetSettings(
            mapToStandardError(error, { known: knownError(error) }),
            unset,
          );
        }
      }
      if ("Tags" in patch) {
        await writeTags("MaintenanceWindow", WindowId, params.Tags ?? {});
      }
    },

    delete: async ({ WindowId }) => {
      try {
        await systemsManagerClient().deleteMaintenanceWindow({ WindowId });
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type SystemsManagerMaintenanceWindowInstance = InstanceType<
  typeof SystemsManagerMaintenanceWindow
>;

/**
 * Matches a cron expression for a weekday in a certain week of the month, such
 * as `TUE#3` or the last Thursday, `THUL`. AWS refuses an offset with others.
 */
const WEEKDAY_OF_MONTH = /#|\b([1-7]|SUN|MON|TUE|WED|THU|FRI|SAT)L\b/i;

/** An unset field might be returned empty. */
const optionalSettings = (window: GetMaintenanceWindowOutput) => ({
  Description: window.Description || undefined,
  ScheduleTimezone: window.ScheduleTimezone || undefined,
  ScheduleOffset: window.ScheduleOffset || undefined,
  StartDate: window.StartDate || undefined,
  EndDate: window.EndDate || undefined,
});

const windowRequest = (params: SystemsManagerMaintenanceWindowParams) => ({
  Name: params.Name,
  Description: params.Description,
  Schedule: params.Schedule,
  ScheduleTimezone: params.ScheduleTimezone,
  ScheduleOffset: params.ScheduleOffset,
  StartDate: params.StartDate,
  EndDate: params.EndDate,
  Duration: params.Duration,
  Cutoff: params.Cutoff,
  AllowUnassociatedTargets: params.AllowUnassociatedTargets,
});

async function getWindow(
  WindowId: string,
): Promise<GetMaintenanceWindowOutput> {
  const systemsManager = systemsManagerClient();
  try {
    return await systemsManager.getMaintenanceWindow({ WindowId });
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        "SystemsManagerMaintenanceWindow was not found",
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
