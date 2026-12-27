import * as v from "valibot";

/** A queue's name, as Cloudflare accepts it. */
export const queueNameSchema = v.pipe(
  v.string(),
  v.regex(
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/,
    "A queue name must be 1 to 63 lowercase letters, digits and hyphens, and can't start or end with a hyphen.",
  ),
);

/** A whole number from `min` to `max`. */
export const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
