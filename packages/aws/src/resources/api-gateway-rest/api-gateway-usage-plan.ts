// Checking level: untested
import * as v from "valibot";
import {
  containsUnknownAfterApply,
  resource,
  sameValue,
} from "@notation/resource";
import type { GetUsagePlanOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagsOfMap } from "src/resources/utils/tags";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  arnPart,
  configureNew,
  createWithId,
  fieldOperations,
  findLive,
  fixedNames,
  listOperations,
  memberOperations,
  observe,
  optionalText,
  ownId,
  PROVIDER,
  readLive,
  refuseRemoval,
  remove,
  sendPatch,
  setTags,
  tags,
  type Field,
  type Operation,
} from "./shared";

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/usage-plan"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayUsagePlan";

const count = v.pipe(v.number(), v.integer(), v.minValue(0));
const throttle = v.strictObject({
  burstLimit: v.optional(count),
  /** Requests for each second. */
  rateLimit: v.optional(v.pipe(v.number(), v.minValue(0))),
});
const apiStage = v.strictObject({
  apiId: v.string(),
  stage: v.string(),
  /**
   * The limits of single methods, by path and method, such as `/orders/GET`.
   * They can't change after the plan has the stage.
   */
  throttle: v.optional(v.record(v.string(), throttle)),
});
type ApiStage = v.InferOutput<typeof apiStage>;

const items = {
  UsagePlanId: ownId,
  UsagePlanName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  Description: optionalText,
  /** The stages that the keys of the plan can call. */
  ApiStages: {
    propertyType: "param",
    presence: "optional",
    value: v.array(apiStage),
  },
  /** The limits for each key. AWS can let more requests through. */
  Throttle: { propertyType: "param", presence: "optional", value: throttle },
  /** How many requests each key has. AWS can let more requests through. */
  Quota: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      limit: count,
      period: v.picklist(values["quota.period"]),
      /** How many requests the first period has fewer. */
      offset: v.optional(count),
    }),
  },
  /** The ID of a product in AWS Marketplace. */
  ProductCode: optionalText,
  Tags: tags,
} as const;

const FIELDS: Record<string, Field> = {
  UsagePlanName: { path: "/name" },
  Description: { path: "/description" },
  ProductCode: { path: "/productCode", removable: true },
};

/**
 * Untested. Replacement is disabled. The stages that a set of API keys can
 * call, and how often. Create always makes another plan.
 *
 * Follows the blueprint `aws/api-gateway/usage-plan` at version 1.0.0.
 */
export const APIGatewayUsagePlan = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayUsagePlan",
  provider: PROVIDER,
  deletes: "access of its API keys",
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: async (params, context) => {
      const client = apiGatewayClient();
      const made = context?.UsagePlanId;
      const UsagePlanId =
        typeof made === "string"
          ? made
          : await createWithId(NAME, () =>
              client.createUsagePlan({
                name: params.UsagePlanName,
                description: params.Description,
                apiStages: params.ApiStages,
                throttle: params.Throttle,
                quota: params.Quota,
                tags: tagMap(params.Tags),
              }),
            );
      if (params.ProductCode) {
        // CreateUsagePlan doesn't take it.
        const patchOperations: Operation[] = [
          { op: "add", path: "/productCode", value: params.ProductCode },
        ];
        await configureNew(
          `the usage plan ${UsagePlanId}`,
          context,
          { UsagePlanId },
          {
            configure: () =>
              client.updateUsagePlan({
                usagePlanId: UsagePlanId,
                patchOperations,
              }),
            delete: () => deletePlan(UsagePlanId),
          },
        );
      }
      return { UsagePlanId };
    },

    read: async ({ UsagePlanId }, _context, params) => {
      const live = await readPlan(UsagePlanId);
      return {
        UsagePlanId,
        ...observe(params, settingsOf(live)),
        Tags: tagsOfMap(live.tags),
      };
    },

    update: async ({ UsagePlanId }, patch, params) => {
      const live = await readPlan(UsagePlanId);
      const operations = fieldOperations(
        FIELDS,
        patch,
        params,
        settingsOf(live),
      );
      if ("ApiStages" in patch) {
        operations.push(...stageOperations(params.ApiStages, live.apiStages));
      }
      for (const [name, path, current] of [
        ["Throttle", "/throttle", live.throttle],
        ["Quota", "/quota", live.quota],
      ] as const) {
        if (!(name in patch)) continue;
        const wanted = params[name];
        if (wanted) operations.push(...memberOperations(path, wanted, current));
        else if (current) operations.push({ op: "remove", path });
      }
      // AWS takes one update each 20 seconds, so everything goes in one.
      await sendPatch(operations, (input) =>
        apiGatewayClient().updateUsagePlan({
          usagePlanId: UsagePlanId,
          ...input,
        }),
      );
      if ("Tags" in patch) {
        const id = arnPart("UsagePlanId", UsagePlanId);
        await setTags(`/usageplans/${id}`, live.tags, params.Tags);
      }
    },

    delete: ({ UsagePlanId }) => deletePlan(UsagePlanId),

    rejectChange: (previous, desired) => {
      const removed = refuseRemoval(previous, desired, fixedNames(FIELDS), [
        "Throttle",
        "Quota",
      ]);
      // The ID of a new API isn't known yet, so the update checks it later.
      if (removed || containsUnknownAfterApply(desired?.ApiStages)) {
        return removed;
      }
      const stage =
        otherThrottle(desired?.ApiStages, previous.ApiStages) ??
        withoutThrottle(desired?.ApiStages, previous.ApiStages);
      return stage && fixedThrottle(stage);
    },
  });

export type APIGatewayUsagePlanInstance = InstanceType<
  typeof APIGatewayUsagePlan
>;

const readPlan = (usagePlanId: string) =>
  readLive(NAME, () => apiGatewayClient().getUsagePlan({ usagePlanId }));

/** Deletes a plan. AWS refuses this while the plan has stages. */
async function deletePlan(usagePlanId: string): Promise<void> {
  const client = apiGatewayClient();
  const live = await findLive(() => client.getUsagePlan({ usagePlanId }));
  if (!live) return;
  const patchOperations = stageOperations([], live.apiStages);
  if (patchOperations.length > 0) {
    await remove(() =>
      client.updateUsagePlan({ usagePlanId, patchOperations }),
    );
  }
  await remove(() => client.deleteUsagePlan({ usagePlanId }));
}

const settingsOf = (live: GetUsagePlanOutput) => ({
  UsagePlanName: live.name,
  Description: live.description,
  ApiStages: live.apiStages,
  Throttle: live.throttle,
  Quota: live.quota,
  ProductCode: live.productCode,
});

type LiveStages = GetUsagePlanOutput["apiStages"];

const stageName = ({ apiId, stage }: NonNullable<LiveStages>[number]) =>
  `${apiId}:${stage}`;

/**
 * Returns a stage whose method limits an update would have to change. The
 * config can leave the limits out, and deploy then doesn't change them.
 */
const otherThrottle = (wanted: ApiStage[] = [], current: LiveStages) =>
  wanted.find((stage) => {
    if (!stage.throttle || Object.keys(stage.throttle).length === 0) {
      return false;
    }
    const other = current?.find(
      (entry) => stageName(entry) === stageName(stage),
    );
    return !sameValue(stage.throttle, other?.throttle);
  });

/** Returns a stage that stays in the plan, but no longer sets its limits. */
const withoutThrottle = (
  wanted: ApiStage[] = [],
  previous: ApiStage[] | undefined,
) =>
  wanted.find((stage) => {
    const before = previous?.find(
      (entry) => stageName(entry) === stageName(stage),
    );
    return !stage.throttle && Object.keys(before?.throttle ?? {}).length > 0;
  });

const fixedThrottle = (stage: ApiStage) =>
  `Notation can set the method limits of the stage ${stageName(stage)} only when it creates the usage plan. Keep the previous throttle in ApiStages, or declare another usage plan with its own ID.`;

function stageOperations(
  wanted: ApiStage[] | undefined,
  live: LiveStages,
): Operation[] {
  const other = otherThrottle(wanted, live);
  if (other) throw new Error(fixedThrottle(other));
  return listOperations(
    "/apiStages",
    wanted?.map(stageName),
    live?.map(stageName),
  );
}
