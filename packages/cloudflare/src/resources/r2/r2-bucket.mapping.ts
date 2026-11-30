import type { ResourceMapping } from "@notation/codegen";

const BUCKET = "/accounts/{account_id}/r2/buckets/{bucket_name}";

export default {
  name: "R2Bucket",
  type: "cloudflare/r2/R2Bucket",
  blueprint: "cloudflare/r2/bucket.json",
  root: "",
  key: {
    AccountId: { field: "account_id", role: "secondaryKey" },
    BucketName: { field: "name", role: "primaryKey" },
    // Every request for a bucket outside the default jurisdiction needs the
    // jurisdiction header, so it is part of the key.
    Jurisdiction: { field: "jurisdiction", role: "secondaryKey" },
  },
  exclude: {
    cors: "R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.",
    lifecycle: "R2LifecycleRule manages each rule of lifecycle.rules.",
    lock: "R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.",
    managedDomain: "R2PublicAccess manages the bucket's r2.dev domain.",
    localUploads:
      "R2Bucket doesn't set the bucket's local uploads setting yet. Main doesn't either.",
    sippy:
      "R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either.",
  },
  params: {
    // The name that the create request and main use.
    LocationHint: { field: "location" },
    // The patch refuses a request without the storage class header, and
    // the update sends the patch, so the param is required.
    StorageClass: { presence: "required" },
  },
  derive: { AccountId: "accountId" },
  unread: {
    LocationHint:
      "Cloudflare returns the location in uppercase, and chooses one when the create has no hint, so the read differs from the param.",
  },
  operations: {
    create: {
      call: "POST /accounts/{account_id}/r2/buckets",
      name: "CreateBucket",
    },
    update: { call: `PATCH ${BUCKET}`, name: "PatchBucket" },
    read: { call: `GET ${BUCKET}`, name: "GetBucket" },
    delete: { call: `DELETE ${BUCKET}`, name: "DeleteBucket" },
  },
  everyCall: {
    "10000 permission": "fail",
    "9106 permission": "fail",
    "10040 invalid input": "fail",
  },
  errors: {
    CreateBucket: {
      "10003 permission": "fail",
      "10004 already exists": "fail",
      "10073 retry": "fail",
      "10005 invalid input": "fail",
      "10044 invalid input": "fail",
      "10009 quota": "fail",
      "status 400 invalid input": "fail",
    },
    PatchBucket: {
      "10006 not found": "fail",
      "10062 invalid input": "fail",
    },
    GetBucket: {
      "10006 not found": "notFound",
    },
    DeleteBucket: {
      "10006 not found": "notFound",
      "10008 refused": {
        message:
          "The bucket has objects, and Cloudflare only deletes an empty bucket. Delete its objects, then deploy again.",
      },
    },
  },
} satisfies ResourceMapping;
