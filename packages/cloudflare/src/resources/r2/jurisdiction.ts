import * as v from "valibot";
import { everyValue } from "@notation/resource";
import type { BucketJurisdiction } from "@notation/blueprints/cloudflare/r2/bucket";

export type Jurisdiction = BucketJurisdiction;

export const jurisdictionSchema = v.picklist(
  everyValue<Jurisdiction>()(["default", "eu", "us", "fedramp"]),
);
