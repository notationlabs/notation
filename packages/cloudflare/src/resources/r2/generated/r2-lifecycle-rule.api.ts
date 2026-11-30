import { type Operation } from "src/api/operation";
import type {
  AddLifecycleRuleInput,
  ReplaceLifecycleRuleInput,
  GetLifecycleRulesInput,
  RemoveLifecycleRuleInput,
  R2LifecycleRuleCreateParams,
  R2LifecycleRuleKey,
} from "./r2-lifecycle-rule.schema";

export const keyRequest = (key: R2LifecycleRuleKey) => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
});

export const keyOf = (
  params: R2LifecycleRuleCreateParams,
): R2LifecycleRuleKey => ({
  AccountId: params.AccountId,
  BucketName: params.BucketName,
  Jurisdiction: params.Jurisdiction,
  RuleId: params.RuleId,
});

export const writeRequest = (
  key: R2LifecycleRuleKey,
  entries: unknown[],
): AddLifecycleRuleInput => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
  lifecycle_rules: entries,
});

/** The members of the GetLifecycleRules result that the resource reads. */
export type GetLifecycleRulesOutput = {
  rules?: Array<{
    id?: string | null;
    enabled?: boolean | null;
    conditions?: { prefix?: string | null } | null;
    deleteObjectsTransition?: {
      condition?: {
        type?: "Age" | "Date" | null;
        maxAge?: number | null;
        date?: string | null;
      } | null;
    } | null;
    abortMultipartUploadsTransition?: {
      condition?: { type?: "Age" | null; maxAge?: number | null } | null;
    } | null;
    storageClassTransitions?: Array<{
      condition?: {
        type?: "Age" | "Date" | null;
        maxAge?: number | null;
        date?: string | null;
      } | null;
      storageClass?: "InfrequentAccess" | null;
    }> | null;
  }> | null;
};

export type R2LifecycleRuleEntry = NonNullable<
  GetLifecycleRulesOutput["rules"]
>[number];

export const entriesOf = (
  output: GetLifecycleRulesOutput,
): R2LifecycleRuleEntry[] => output.rules ?? [];

export const isEntry = (entry: R2LifecycleRuleEntry, key: R2LifecycleRuleKey) =>
  entry.id === key.RuleId;

export const toEntry = (params: R2LifecycleRuleCreateParams) => ({
  id: params.RuleId,
  enabled: params.Enabled,
  conditions: { prefix: params.Prefix },
  deleteObjectsTransition: params.DeleteObjectsTransition,
  abortMultipartUploadsTransition: params.AbortMultipartUploadsTransition,
  storageClassTransitions: params.StorageClassTransitions,
});

export const fromEntry = (entry: R2LifecycleRuleEntry) =>
  ({
    Enabled: entry.enabled ?? undefined,
    Prefix: entry.conditions?.prefix ?? undefined,
    DeleteObjectsTransition: entry.deleteObjectsTransition ?? undefined,
    AbortMultipartUploadsTransition:
      entry.abortMultipartUploadsTransition ?? undefined,
    StorageClassTransitions: entry.storageClassTransitions ?? undefined,
  }) as Omit<R2LifecycleRuleCreateParams, keyof R2LifecycleRuleKey>;

/** PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle */
export const addLifecycleRule = {
  name: "AddLifecycleRule",
  method: "PUT",
  path: (input: AddLifecycleRuleInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/lifecycle`,
  headers: (input: AddLifecycleRuleInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  body: (input: AddLifecycleRuleInput) => ({ rules: input.lifecycle_rules }),
  errors: [
    {
      tag: "10000 permission",
      matchers: [{ code: 10000, status: 401 }],
      action: "fail",
    },
    {
      tag: "9106 permission",
      matchers: [{ code: 9106, status: 400 }],
      action: "fail",
    },
    {
      tag: "10006 not found",
      matchers: [{ code: 10006, status: 404 }],
      action: "fail",
    },
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
    {
      tag: "10061 invalid input",
      matchers: [
        {
          code: 10061,
          status: 400,
          message: { matches: "^Invalid Lifecycle Configuration: .*$" },
        },
      ],
      action: "fail",
    },
    {
      tag: "10061 quota",
      matchers: [
        {
          code: 10061,
          status: 400,
          message:
            "Invalid Lifecycle Configuration: Cannot have more than 1000 rules.",
        },
      ],
      action: "fail",
    },
  ],
} as const satisfies Operation;

/** PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle */
export const replaceLifecycleRule = {
  name: "ReplaceLifecycleRule",
  method: "PUT",
  path: (input: ReplaceLifecycleRuleInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/lifecycle`,
  headers: (input: ReplaceLifecycleRuleInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  body: (input: ReplaceLifecycleRuleInput) => ({
    rules: input.lifecycle_rules,
  }),
  errors: [
    {
      tag: "10000 permission",
      matchers: [{ code: 10000, status: 401 }],
      action: "fail",
    },
    {
      tag: "9106 permission",
      matchers: [{ code: 9106, status: 400 }],
      action: "fail",
    },
    {
      tag: "10006 not found",
      matchers: [{ code: 10006, status: 404 }],
      action: "fail",
    },
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
    {
      tag: "10061 invalid input",
      matchers: [
        {
          code: 10061,
          status: 400,
          message: { matches: "^Invalid Lifecycle Configuration: .*$" },
        },
      ],
      action: "fail",
    },
    {
      tag: "10061 quota",
      matchers: [
        {
          code: 10061,
          status: 400,
          message:
            "Invalid Lifecycle Configuration: Cannot have more than 1000 rules.",
        },
      ],
      action: "fail",
    },
  ],
} as const satisfies Operation;

/** GET /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle */
export const getLifecycleRules = {
  name: "GetLifecycleRules",
  method: "GET",
  path: (input: GetLifecycleRulesInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/lifecycle`,
  result: undefined as unknown as GetLifecycleRulesOutput,
  headers: (input: GetLifecycleRulesInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  errors: [
    {
      tag: "10000 permission",
      matchers: [{ code: 10000, status: 401 }],
      action: "fail",
    },
    {
      tag: "9106 permission",
      matchers: [{ code: 9106, status: 400 }],
      action: "fail",
    },
    {
      tag: "10006 not found",
      matchers: [{ code: 10006, status: 404 }],
      action: { value: undefined },
    },
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
  ],
} as const satisfies Operation;

/** PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle */
export const removeLifecycleRule = {
  name: "RemoveLifecycleRule",
  method: "PUT",
  path: (input: RemoveLifecycleRuleInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/lifecycle`,
  headers: (input: RemoveLifecycleRuleInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  body: (input: RemoveLifecycleRuleInput) => ({ rules: input.lifecycle_rules }),
  errors: [
    {
      tag: "10000 permission",
      matchers: [{ code: 10000, status: 401 }],
      action: "fail",
    },
    {
      tag: "9106 permission",
      matchers: [{ code: 9106, status: 400 }],
      action: "fail",
    },
    {
      tag: "10006 not found",
      matchers: [{ code: 10006, status: 404 }],
      action: { value: undefined },
    },
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
    {
      tag: "10061 invalid input",
      matchers: [
        {
          code: 10061,
          status: 400,
          message: { matches: "^Invalid Lifecycle Configuration: .*$" },
        },
      ],
      action: "fail",
    },
    {
      tag: "10061 quota",
      matchers: [
        {
          code: 10061,
          status: 400,
          message:
            "Invalid Lifecycle Configuration: Cannot have more than 1000 rules.",
        },
      ],
      action: "fail",
    },
  ],
} as const satisfies Operation;
