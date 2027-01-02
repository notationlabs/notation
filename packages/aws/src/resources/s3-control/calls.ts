import * as v from "valibot";
import { callsByCode } from "src/resources/utils/calls-by-code";

/** Makes the calls of S3 Control, which know these errors. */
export const s3ControlCalls = callsByCode({
  NoSuchAccessPoint: "not found",
  NoSuchAccessPointPolicy: "not found",
  NoSuchMultiRegionAccessPoint: "not found",
  AccessGrantsInstanceNotExistsError: "not found",
  AccessGrantsInstanceAlreadyExists: "already exists",
  AccessGrantsInstanceNotEmptyError: "refused",
});

export const accountId = v.pipe(
  v.string(),
  v.regex(/^\d{12}$/, "Expected the 12 digits of an account ID"),
);
