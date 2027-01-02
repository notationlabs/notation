import * as v from "valibot";

/**
 * The name of a parameter group, option group, database or final snapshot of
 * RDS, Neptune or DocumentDB. AWS stores a name in lowercase, or may do so, so an uppercase letter is
 * refused. Otherwise the name that a read returns would differ from the config.
 */
export const databaseName = (length: number) =>
  v.pipe(
    v.string(),
    v.maxLength(length),
    v.regex(
      /^[a-z](-?[a-z0-9])*$/,
      "Expected lowercase letters, digits and single hyphens, starting with a letter and not ending with a hyphen",
    ),
  );
