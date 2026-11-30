import { type Operation } from "src/api/operation";
import type {
  CreateBucketInput,
  PatchBucketInput,
  GetBucketInput,
  DeleteBucketInput,
  R2BucketCreateParams,
  R2BucketKey,
  R2BucketUpdateParams,
} from "./r2-bucket.schema";

export const createRequest = (
  params: R2BucketCreateParams,
): CreateBucketInput => ({
  account_id: params.AccountId,
  jurisdiction: params.Jurisdiction,
  name: params.BucketName,
  location: params.LocationHint,
  storage_class: params.StorageClass,
});

export const updateRequest = (
  key: R2BucketKey,
  params: R2BucketUpdateParams,
): PatchBucketInput => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
  storage_class: params.StorageClass,
});

export const keyRequest = (key: R2BucketKey) => ({
  account_id: key.AccountId,
  name: key.BucketName,
  jurisdiction: key.Jurisdiction,
});

/** The members of the GetBucket result that the resource reads. */
export type GetBucketOutput = {
  storage_class?: "Standard" | "InfrequentAccess" | null;
  creation_date?: string | null;
};

export const readParams = (output: GetBucketOutput) => ({
  StorageClass: output.storage_class ?? undefined,
  CreationDate: output.creation_date ?? undefined,
});

/** POST /accounts/{account_id}/r2/buckets */
export const createBucket = {
  name: "CreateBucket",
  method: "POST",
  path: (input: CreateBucketInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets`,
  headers: (input: CreateBucketInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
  }),
  body: (input: CreateBucketInput) => ({
    name: input.name,
    locationHint: input.location,
    storageClass: input.storage_class,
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
      tag: "10003 permission",
      matchers: [{ code: 10003, status: 403 }],
      action: "fail",
    },
    {
      tag: "10004 already exists",
      matchers: [{ code: 10004, status: 409 }],
      action: "fail",
    },
    {
      tag: "10073 retry",
      matchers: [{ code: 10073, status: 409 }],
      action: "fail",
    },
    {
      tag: "10005 invalid input",
      matchers: [{ code: 10005, status: 400 }],
      action: "fail",
    },
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
    {
      tag: "10044 invalid input",
      matchers: [{ code: 10044, status: 400 }],
      action: "fail",
    },
    {
      tag: "10009 quota",
      matchers: [{ code: 10009, status: 400 }],
      action: "fail",
    },
    {
      tag: "status 400 invalid input",
      matchers: [{ status: 400, message: "BadRequest: invalid jurisdiction" }],
      action: "fail",
    },
  ],
} as const satisfies Operation;

/** PATCH /accounts/{account_id}/r2/buckets/{bucket_name} */
export const patchBucket = {
  name: "PatchBucket",
  method: "PATCH",
  path: (input: PatchBucketInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}`,
  headers: (input: PatchBucketInput) => ({
    "cf-r2-jurisdiction": input.jurisdiction,
    "cf-r2-storage-class": input.storage_class,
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
      tag: "10062 invalid input",
      matchers: [{ code: 10062, status: 400 }],
      action: "fail",
    },
  ],
} as const satisfies Operation;

/** GET /accounts/{account_id}/r2/buckets/{bucket_name} */
export const getBucket = {
  name: "GetBucket",
  method: "GET",
  path: (input: GetBucketInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}`,
  result: undefined as unknown as GetBucketOutput,
  headers: (input: GetBucketInput) => ({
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

/** DELETE /accounts/{account_id}/r2/buckets/{bucket_name} */
export const deleteBucket = {
  name: "DeleteBucket",
  method: "DELETE",
  path: (input: DeleteBucketInput) =>
    `/accounts/${encodeURIComponent(input.account_id)}/r2/buckets/${encodeURIComponent(input.name)}`,
  headers: (input: DeleteBucketInput) => ({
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
      tag: "10008 refused",
      matchers: [{ code: 10008, status: 409 }],
      action: {
        message:
          "The bucket has objects, and Cloudflare only deletes an empty bucket. Delete its objects, then deploy again.",
      },
    },
    {
      tag: "10040 invalid input",
      matchers: [{ code: 10040, status: 400 }],
      action: "fail",
    },
  ],
} as const satisfies Operation;
