import { type Operation } from "src/api/operation";
import type {
  EnablePublicAccessInput,
  GetPublicAccessInput,
  DisablePublicAccessInput,
  R2PublicAccessCreateParams,
  R2PublicAccessKey,
} from "./r2-public-access.schema";

export const keyRequest = (key: R2PublicAccessKey) => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
});

export const keyOf = (
  params: R2PublicAccessCreateParams,
): R2PublicAccessKey => ({
  AccountId: params.AccountId,
  BucketName: params.BucketName,
  Jurisdiction: params.Jurisdiction,
});

export const createRequest = (
  key: R2PublicAccessKey,
): EnablePublicAccessInput => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
  managedDomain_enabled: true,
});

export const deleteRequest = (
  key: R2PublicAccessKey,
): DisablePublicAccessInput => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
  managedDomain_enabled: false,
});

/** The members of the GetPublicAccess result that the resource reads. */
export type GetPublicAccessOutput = {
  enabled?: boolean | null;
  domain?: string | null;
  bucketId?: string | null;
};

export const exists = (output: GetPublicAccessOutput) =>
  output.enabled === true;

export const readParams = (output: GetPublicAccessOutput) => ({
  Domain: output.domain ?? undefined,
  BucketId: output.bucketId ?? undefined,
});

/** PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed */
export const enablePublicAccess = {
  name: "EnablePublicAccess",
  method: "PUT",
  path: (input: EnablePublicAccessInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/domains/managed`,
  headers: (input: EnablePublicAccessInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  body: (input: EnablePublicAccessInput) => ({
    enabled: input.managedDomain_enabled,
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
  ],
} as const satisfies Operation;

/** GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed */
export const getPublicAccess = {
  name: "GetPublicAccess",
  method: "GET",
  path: (input: GetPublicAccessInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/domains/managed`,
  result: undefined as unknown as GetPublicAccessOutput,
  headers: (input: GetPublicAccessInput) => ({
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

/** PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed */
export const disablePublicAccess = {
  name: "DisablePublicAccess",
  method: "PUT",
  path: (input: DisablePublicAccessInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}/domains/managed`,
  headers: (input: DisablePublicAccessInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  body: (input: DisablePublicAccessInput) => ({
    enabled: input.managedDomain_enabled,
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
