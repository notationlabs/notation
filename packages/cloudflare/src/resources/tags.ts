import * as v from "valibot";

/** The most tags that Cloudflare keeps for one resource. */
const MAX_TAGS = 25;

// Cloudflare counts characters as code points, as a regex with the `u` flag
// does. A combining mark isn't a letter, so a key must be in composed form.
// Cloudflare knows the letters of Unicode 15.0. It refuses a key with a newer
// letter, which this regex can accept.
const keySchema = v.pipe(
  v.string(),
  v.regex(
    /^[\p{L}\p{Nd}_.-]{1,256}$/u,
    "A tag key must be 1 to 256 letters, digits, underscores, periods and hyphens.",
  ),
);

const valueSchema = v.pipe(
  v.string(),
  v.regex(
    /^[^\0\p{Cs}]{0,1024}$/u,
    "A tag value can have at most 1024 characters, and no null character or unpaired surrogate.",
  ),
);

/**
 * The validator of all tags of `owner`, such as "An R2 bucket", which the
 * resource class `className` manages.
 */
export const tagsSchema = (owner: string, className: string) =>
  // The number of tags is checked before `v.record`, which leaves out the keys
  // `__proto__`, `constructor` and `prototype`. Cloudflare accepts all three.
  v.pipe(
    v.custom<Record<string, string>>(
      (tags) =>
        typeof tags === "object" &&
        tags !== null &&
        Object.keys(tags).length > 0,
      `Tags must be an object with at least one tag. To remove the tags, remove the ${className} resource.`,
    ),
    v.check(
      (tags) => Object.keys(tags).length <= MAX_TAGS,
      `${owner} can have at most ${MAX_TAGS} tags.`,
    ),
    v.record(keySchema, valueSchema),
  );
