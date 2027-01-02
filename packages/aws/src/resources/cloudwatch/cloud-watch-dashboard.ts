// Checking level: untested
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError, sameValue } from "@notation/resource";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import { change, orMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { tagList, type Tags } from "src/resources/utils/tags";
import { cloudWatchClient } from "./client";
import { readTags, setTags, takeoverRefusal } from "./shared";

/** The content of a dashboard, such as `{ widgets: [] }`. */
export type CloudWatchDashboardBody = Record<string, any>;

type Settings = { DashboardBody: CloudWatchDashboardBody; Tags?: Tags };

export type CloudWatchDashboardSchema = {
  Key: { DashboardName: string };
  CreateParams: { DashboardName: string } & Settings;
  UpdateParams: Settings;
  ReadResult: { DashboardArn: string };
};

const NAME = "CloudWatchDashboard";

const cloudWatchDashboard = resource<CloudWatchDashboardSchema>({
  type: "aws/cloudwatch/CloudWatchDashboard",
  provider: "@notation/aws/resources/cloudwatch",
  deletes: false,
  // PutDashboard replaces a dashboard that exists, whoever made it.
  requireCreateResult: true,
  untested: true,
});

/**
 * Untested. Replacement is disabled. A CloudWatch dashboard. Its name is unique
 * in the account, in all Regions. Create fails if the name is taken. If someone
 * else creates a dashboard with the name between the read and the create,
 * deploy overwrites it.
 *
 * Follows the blueprints `aws/cloudwatch/dashboard` and `aws/cloudwatch/tags`
 * at version 1.0.0.
 */
export const CloudWatchDashboard = refuseCredentials(
  cloudWatchDashboard
    .defineSchema({
      DashboardName: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.pipe(v.string(), v.minLength(1)),
      },
      /**
       * The widgets and variables, in the form that CloudWatch documents. It
       * must not contain secrets.
       */
      DashboardBody: {
        propertyType: "param",
        presence: "required",
        value: v.record(v.string(), v.any()),
      },
      /**
       * The tags of the dashboard.
       *
       * Default: `{}`.
       */
      Tags: {
        propertyType: "param",
        presence: "optional",
        default: {},
        value: tagsValue,
      },
      /** The ARN of the dashboard. */
      DashboardArn: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async (params) => {
        const { DashboardName } = params;
        if (await orMissing(getDashboard(DashboardName))) {
          throw takeoverRefusal("a dashboard", DashboardName);
        }
        try {
          // The answer can have warnings about a dashboard that it saved.
          await cloudWatchClient().putDashboard({
            ...putRequest(DashboardName, params),
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          const known = matchError(error);
          if (known?.kind === "already exists") throw error;
          throw mapToStandardCreateError(error, { known });
        }
      },

      read: async (key, _context, params) => {
        const live = await getDashboard(key.DashboardName);
        const body = parsed(live.DashboardBody);
        return {
          ...key,
          // The order of the members means nothing in JSON.
          DashboardBody: sameValue(body, params?.DashboardBody)
            ? params!.DashboardBody
            : body,
          Tags: await readTags(live.DashboardArn),
          DashboardArn: live.DashboardArn,
        };
      },

      update: async ({ DashboardName }, patch, params) => {
        // A missing dashboard fails here. A put would make a new one.
        const live = await getDashboard(DashboardName);
        if ("DashboardBody" in patch) {
          await change(() =>
            cloudWatchClient().putDashboard(putRequest(DashboardName, params)),
          );
        }
        if ("Tags" in patch)
          await setTags(live.DashboardArn, params.Tags ?? {});
      },

      delete: async ({ DashboardName }) => {
        try {
          await cloudWatchClient().deleteDashboards({
            DashboardNames: [DashboardName],
          });
        } catch (error) {
          if (!isMissing(error)) throw mapToStandardError(error);
        }
      },
    }),
  {
    reason:
      "Everyone who can read the dashboard sees its body, and Notation would store the secret in its state.",
  },
);

export type CloudWatchDashboardInstance = InstanceType<
  typeof CloudWatchDashboard
>;

/** Returns the text for a body that someone wrote and that isn't an object. */
function parsed(text: string): CloudWatchDashboardBody {
  try {
    return JSON.parse(text);
  } catch {
    return { unreadable: text };
  }
}

const putRequest = (DashboardName: string, { DashboardBody }: Settings) => ({
  DashboardName,
  DashboardBody: JSON.stringify(DashboardBody),
});

// The API model calls the error DashboardNotFoundError. CloudWatch sends the
// older code ResourceNotFound with it, which the SDK uses as its name.
const isMissing = (error: unknown) =>
  matchError(error)?.kind === "not found" ||
  errorMetadata(error)?.code === "ResourceNotFound";

async function getDashboard(DashboardName: string) {
  try {
    return await cloudWatchClient().getDashboard({ DashboardName });
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
    throw new ResourceNotFoundError(`${NAME} was not found`, { cause: error });
  }
}
