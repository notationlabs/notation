import * as v from "valibot";
import type { BucketJurisdiction } from "@notation/blueprints/cloudflare/r2/bucket";

export type Jurisdiction = BucketJurisdiction;

export const jurisdictionSchema = v.picklist([
  "default",
  "eu",
  "us",
  "fedramp",
] satisfies Jurisdiction[]);
