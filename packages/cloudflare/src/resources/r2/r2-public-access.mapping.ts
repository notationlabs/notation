import type { ResourceMapping } from "@notation/codegen";

const MANAGED =
  "/accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed";

export default {
  name: "R2PublicAccess",
  type: "cloudflare/r2/R2PublicAccess",
  blueprint: "cloudflare/r2/bucket.json",
  root: "managedDomain",
  key: {
    AccountId: { field: "account_id", role: "secondaryKey" },
    BucketName: { field: "name", role: "primaryKey" },
    Jurisdiction: { field: "jurisdiction", role: "secondaryKey" },
  },
  // The resource is the access, so it exists while the access is on.
  exists: { field: "managedDomain.enabled", value: "true" },
  operations: {
    create: { call: `PUT ${MANAGED}`, name: "EnablePublicAccess" },
    read: { call: `GET ${MANAGED}`, name: "GetPublicAccess" },
    delete: { call: `PUT ${MANAGED}`, name: "DisablePublicAccess" },
  },
  everyCall: {
    "10000 permission": "fail",
    "9106 permission": "fail",
    "10040 invalid input": "fail",
  },
  errors: {
    EnablePublicAccess: { "10006 not found": "fail" },
    GetPublicAccess: { "10006 not found": "notFound" },
    // The access goes with its bucket.
    DisablePublicAccess: { "10006 not found": "notFound" },
  },
} satisfies ResourceMapping;
