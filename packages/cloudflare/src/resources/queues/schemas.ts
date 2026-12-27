import * as v from "valibot";

/** A queue's name, as Cloudflare accepts it. */
export const queueNameSchema = v.pipe(
  v.string(),
  v.regex(
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/,
    "A queue name must be 1 to 63 lowercase letters, digits and hyphens, and can't start or end with a hyphen.",
  ),
);

/** The ID that Cloudflare gives a queue. */
export const queueIdSchema = v.pipe(
  v.string(),
  v.regex(
    /^[\da-f]{32}$/,
    "QueueId must be the ID of a Cloudflare queue, which has 32 hexadecimal digits in lower case. It can't be the queue's name.",
  ),
);

/** A whole number from `min` to `max`. */
export const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
