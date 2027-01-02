import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardCreateError } from "src/resources/utils/errors";

/**
 * The name of a function. The calls also take an ARN and a name with a
 * qualifier, but then two configs could mean the same resource.
 */
export const functionName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9-_]{1,64}$/,
    "Expected the name of the function, without an ARN or a version",
  ),
);

/** The name of an alias or the number of a version. */
export const qualifier = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9-_]{1,128}$/,
    "Expected the name of an alias or the number of a version",
  ),
);

/**
 * Returns the error to throw for a create that failed. A conflict stays a plain
 * error, so that deploy never takes over what someone else made.
 */
export function createError(error: unknown): unknown {
  const known = matchError(error);
  if (known?.kind === "already exists") return error;
  return mapToStandardCreateError(error, { known });
}

/** Refuses to overwrite a setting of a function that exists before a create. */
export const existsError = (setting: string) =>
  new Error(
    `${setting} already exists, and Notation can't confirm that this deployment created it. Delete it and deploy again only if nothing else manages it. If an earlier deploy was interrupted, it may have made it.`,
  );
