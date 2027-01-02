// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetCapacityReservationOutput } from "@notation/blueprints-aws-athena";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { athenaClient } from "./client";
import { change, find, found, isMissing, readTags, setTags } from "./shared";

export type AthenaCapacityReservationUpdateParams = {
  TargetDpus: number;
  Tags?: Tags;
};

export type AthenaCapacityReservationSchema = {
  Key: { Name: string };
  CreateParams: { Name: string } & AthenaCapacityReservationUpdateParams;
  UpdateParams: AthenaCapacityReservationUpdateParams;
  ReadResult: {};
};

const athenaCapacityReservation = resource<AthenaCapacityReservationSchema>({
  type: "aws/athena/AthenaCapacityReservation",
  provider: "@notation/aws/resources/athena",
  deletes: "reserved query capacity",
  untested: true,
  requireCreateResult: true,
});

const athenaCapacityReservationSchema = athenaCapacityReservation.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9._-]{1,128}$/,
        "Expected 1 to 128 letters, digits and . _ -",
      ),
    ),
  },
  /** The data processing units to reserve. AWS charges for them by the hour. */
  TargetDpus: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(4),
      v.multipleOf(4, "Expected a multiple of 4"),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const);

const NAME = "AthenaCapacityReservation";

/**
 * Untested. Replacement is disabled. Query capacity that only the workgroups
 * assigned to it use. Create fails when a reservation has the name, and deploy
 * doesn't take it over. Deploy waits until the capacity is there. Delete cancels
 * the reservation first, and succeeds when it is already gone.
 *
 * Follows the blueprint `aws/athena/capacity-reservation` at version 1.0.0.
 */
export const AthenaCapacityReservation =
  athenaCapacityReservationSchema.defineOperations({
    create: async ({ Name, TargetDpus, Tags }) => {
      const live = await findReservation(Name);
      if (live) {
        throw new Error(
          live.Status === "CANCELLED" || live.Status === "CANCELLING"
            ? `The capacity reservation ${Name} is cancelled, and Athena keeps its name for 45 days. Delete it in Athena and deploy again, or choose another name.`
            : `Athena already has a capacity reservation named ${Name}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name.`,
        );
      }
      try {
        await athenaClient().createCapacityReservation({
          Name,
          TargetDpus,
          Tags: tagList(Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async ({ Name }, context) => {
      const live = found(await findReservation(Name), NAME);
      if (live.Status === "CANCELLED" || live.Status === "CANCELLING") {
        throw new Error(
          `Someone cancelled the capacity reservation ${Name} outside Notation, and Athena can't bring it back. Once it is cancelled, delete it in Athena and deploy again to create a new one.`,
        );
      }
      checkState(
        `the capacity reservation ${Name}`,
        live.Status,
        { changing: ["PENDING", "UPDATE_PENDING"], failed: ["FAILED"] },
        context,
      );
      return {
        Name,
        TargetDpus: live.TargetDpus,
        Tags: await readTags("capacity-reservation", Name),
      };
    },

    update: ({ Name }, patch, params, _state, context) =>
      keepContext(context, async () => {
        if ("TargetDpus" in patch) {
          const live = found(await findReservation(Name), NAME);
          const requestedAt = String(
            live.LastAllocation?.RequestTime?.getTime() ?? "",
          );
          if (!context?.resized) {
            await change(() =>
              athenaClient().updateCapacityReservation({
                Name,
                TargetDpus: params.TargetDpus,
              }),
            );
            throw waiting(`Athena to resize ${Name}`, context, {
              resized: true,
              requestedAt,
            });
          }
          checkResize(Name, live, requestedAt, context);
        }
        if ("Tags" in patch) {
          await setTags("capacity-reservation", Name, params.Tags ?? {});
        }
      }),

    delete: ({ Name }, _state, context) =>
      keepContext(context, async () => {
        const live = await findReservation(Name);
        if (!live) return;
        const athena = athenaClient();
        const cancelled = live.Status === "CANCELLED";
        if (
          cancelled ||
          (!context?.cancelled && live.Status !== "CANCELLING")
        ) {
          try {
            await (cancelled
              ? athena.deleteCapacityReservation({ Name })
              : athena.cancelCapacityReservation({ Name }));
          } catch (error) {
            if (isMissing(error)) return;
            throw mapToStandardError(error);
          }
        }
        if (cancelled) return;
        throw waiting(`Athena to cancel ${Name}`, context, { cancelled: true });
      }),
  });

export type AthenaCapacityReservationInstance = InstanceType<
  typeof AthenaCapacityReservation
>;

type LiveReservation = NonNullable<
  GetCapacityReservationOutput["CapacityReservation"]
>;

/** How often a read can still show the allocation from before a resize. */
const STALE_READS = 5;

/**
 * Checks a resize that an earlier attempt asked for. Athena can report the
 * reservation as active although it couldn't allocate the units.
 */
function checkResize(
  Name: string,
  live: LiveReservation,
  requestedAt: string,
  context: NonNullable<Parameters<typeof waiting>[1]>,
): void {
  checkState(
    `the capacity reservation ${Name}`,
    live.Status,
    {
      changing: ["PENDING", "UPDATE_PENDING"],
      failed: ["FAILED", "CANCELLING", "CANCELLED"],
    },
    context,
  );
  const { Status, StatusMessage } = live.LastAllocation ?? {};
  const stale =
    requestedAt === context.requestedAt && Number(context.waits) < STALE_READS;
  if (Status === "PENDING" || (Status === "FAILED" && stale)) {
    throw waiting(`Athena to resize ${Name}`, context);
  }
  if (Status === "FAILED") {
    throw new Error(
      `Athena couldn't resize the capacity reservation ${Name}: ${StatusMessage ?? "it gave no reason"}. Choose another TargetDpus, or deploy again later.`,
    );
  }
}

const findReservation = async (
  Name: string,
): Promise<LiveReservation | undefined> =>
  (await find(() => athenaClient().getCapacityReservation({ Name })))
    ?.CapacityReservation;
