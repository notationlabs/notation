import type { ResourceMapping } from "@notation/codegen";

const LIFECYCLE = "/accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle";

export default {
  name: "R2LifecycleRule",
  type: "cloudflare/r2/R2LifecycleRule",
  blueprint: "cloudflare/r2/bucket.json",
  root: "lifecycle.rules[]",
  key: {
    AccountId: { field: "account_id", role: "secondaryKey" },
    BucketName: { field: "name", role: "secondaryKey" },
    Jurisdiction: { field: "jurisdiction", role: "secondaryKey" },
    RuleId: { field: "lifecycle.rules[].id", role: "primaryKey" },
  },
  // The prefix is the only condition, so it is a param of its own.
  expand: ["lifecycle.rules[].conditions"],
  operations: {
    create: { call: `PUT ${LIFECYCLE}`, name: "AddLifecycleRule" },
    update: { call: `PUT ${LIFECYCLE}`, name: "ReplaceLifecycleRule" },
    read: { call: `GET ${LIFECYCLE}`, name: "GetLifecycleRules" },
    delete: { call: `PUT ${LIFECYCLE}`, name: "RemoveLifecycleRule" },
  },
  everyCall: {
    "10000 permission": "fail",
    "9106 permission": "fail",
    "10040 invalid input": "fail",
  },
  errors: {
    AddLifecycleRule: {
      "10006 not found": "fail",
      "10061 invalid input": "fail",
      "10061 quota": "fail",
    },
    ReplaceLifecycleRule: {
      "10006 not found": "fail",
      "10061 invalid input": "fail",
      "10061 quota": "fail",
    },
    GetLifecycleRules: { "10006 not found": "notFound" },
    // The rule goes with its bucket.
    RemoveLifecycleRule: {
      "10006 not found": "notFound",
      "10061 invalid input": "fail",
      "10061 quota": "fail",
    },
  },
} satisfies ResourceMapping;
