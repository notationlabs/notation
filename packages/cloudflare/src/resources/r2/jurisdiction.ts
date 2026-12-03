import * as v from "valibot";
import type { GetBucketInput } from "@notation/blueprints/cloudflare/r2/bucket";

export type Jurisdiction = NonNullable<GetBucketInput["cf-r2-jurisdiction"]>;

export const jurisdictionSchema = v.picklist([
  "default",
  "eu",
  "us",
  "fedramp",
] satisfies Jurisdiction[]);
