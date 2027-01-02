import * as v from "valibot";

/** How often a setting can look unchanged after the call that changes it. */
export const STALE_READS = 3;

/**
 * The name of a table. The calls also take its ARN, but return the name, so
 * config takes only the name.
 */
export const tableName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9_.-]{3,255}$/,
    "Expected the name of a table, not its ARN: 3 to 255 letters, digits and _ . -",
  ),
);

/** Takes a param whose value plan doesn't know yet for an empty list. */
export const listOf = <T>(value: readonly T[] | undefined): readonly T[] =>
  Array.isArray(value) ? value : [];
