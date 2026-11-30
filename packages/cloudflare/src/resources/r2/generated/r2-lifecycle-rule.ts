import { resource, ResourceNotFoundError } from "@notation/resource";
import { send, sendCreate } from "src/api/operation";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";
import * as api from "./r2-lifecycle-rule.api";
import {
  r2LifecycleRuleItems,
  type R2LifecycleRuleCreateParams,
  type R2LifecycleRuleKey,
  type R2LifecycleRuleReadResult,
  type R2LifecycleRuleUpdateParams,
} from "./r2-lifecycle-rule.schema";

export type R2LifecycleRuleSchema = {
  Key: R2LifecycleRuleKey;
  CreateParams: R2LifecycleRuleCreateParams;
  UpdateParams: R2LifecycleRuleUpdateParams;
  ReadResult: R2LifecycleRuleReadResult;
};

const r2LifecycleRule = resource<R2LifecycleRuleSchema>({
  type: "cloudflare/r2/R2LifecycleRule",
  provider: "@notation/cloudflare/resources",
  blocksDeleteOf: [R2Bucket.type],
});

export const R2LifecycleRule = r2LifecycleRule
  .defineSchema(r2LifecycleRuleItems)
  .defineOperations({
    // Checks first, so that an existing entry isn't taken as this create's.
    create: async (params) => {
      const key = api.keyOf(params);
      const output = await send(api.getLifecycleRules, api.keyRequest(key));
      if (!output)
        throw new Error(
          `The R2Bucket of the R2LifecycleRule ${JSON.stringify(key)} doesn't exist.`,
        );
      const entries = api.entriesOf(output);
      if (entries.some((entry) => api.isEntry(entry, key))) {
        throw new Error(
          `The R2Bucket already has the R2LifecycleRule ${JSON.stringify(key)}. Give it another key, or delete the existing one and deploy again.`,
        );
      }
      await sendCreate(
        api.addLifecycleRule,
        api.writeRequest(key, [...entries, api.toEntry(params)]),
      );
    },

    read: async (key) => {
      const output = await send(api.getLifecycleRules, api.keyRequest(key));
      const entry =
        output &&
        api.entriesOf(output).find((entry) => api.isEntry(entry, key));
      if (!entry)
        throw new ResourceNotFoundError("R2LifecycleRule was not found");
      return { ...key, ...api.fromEntry(entry) };
    },

    update: async (key, _patch, params) => {
      const output = await send(api.getLifecycleRules, api.keyRequest(key));
      if (!output)
        throw new Error(
          `The R2Bucket of the R2LifecycleRule ${JSON.stringify(key)} doesn't exist.`,
        );
      const entries = api.entriesOf(output);
      const entry = api.toEntry({ ...params, ...key });
      await send(
        api.replaceLifecycleRule,
        api.writeRequest(
          key,
          entries.some((other) => api.isEntry(other, key))
            ? entries.map((other) => (api.isEntry(other, key) ? entry : other))
            : [...entries, entry],
        ),
      );
    },

    delete: async (key) => {
      const output = await send(api.getLifecycleRules, api.keyRequest(key));
      const entries = output ? api.entriesOf(output) : [];
      if (!entries.some((entry) => api.isEntry(entry, key))) return;
      await send(
        api.removeLifecycleRule,
        api.writeRequest(
          key,
          entries.filter((entry) => !api.isEntry(entry, key)),
        ),
      );
    },
  })
  .requireDependencies<{ r2Bucket: R2BucketInstance }>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.r2Bucket.output.AccountId,
    BucketName: deps.r2Bucket.output.BucketName,
    Jurisdiction: deps.r2Bucket.output.Jurisdiction,
  }));

export type R2LifecycleRuleInstance = InstanceType<typeof R2LifecycleRule>;
