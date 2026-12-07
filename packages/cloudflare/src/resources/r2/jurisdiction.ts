import * as v from "valibot";
import {
  values,
  type BucketJurisdiction,
} from "@notation/blueprints-cloudflare/r2/bucket";

export type Jurisdiction = BucketJurisdiction;

export const jurisdictionSchema = v.picklist(values.jurisdiction);
