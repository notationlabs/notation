import { isPlainObject } from "@notation/resource";
import { isDeepStrictEqual } from "node:util";

/** How Cloudflare can store a text: with some characters as HTML, or in lowercase. */
type Form = "html" | "lowercase";

const entities: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&#34;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

const plainText = (html: string) =>
  html.replace(/&(?:lt|gt|#34|#39|amp);/g, (entity) => entities[entity]!);

/** Returns the value with each text in it in the form that Cloudflare compares. */
function canonical(value: unknown, form: Form): unknown {
  if (typeof value === "string") {
    return form === "html" ? plainText(value) : value.toLowerCase();
  }
  if (Array.isArray(value)) {
    return value.map((entry) => canonical(entry, form));
  }
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, member]) => [
      name,
      canonical(member, form),
    ]),
  );
}

/**
 * Returns a read in which each param of `forms` has the value of `config`, if
 * Cloudflare stores both as the same text. Otherwise deploy would take the
 * stored form for a change that was made outside deploy, and update the
 * resource each time.
 */
export function withOwnForm<T extends object>(
  read: T,
  config: object | undefined,
  forms: Partial<Record<keyof T & string, Form>>,
): T {
  const own = { ...read };
  for (const [name, form] of Object.entries(forms) as [
    keyof T & string,
    Form,
  ][]) {
    const wanted = (config as Partial<T> | undefined)?.[name];
    if (
      wanted !== undefined &&
      isDeepStrictEqual(canonical(wanted, form), canonical(read[name], form))
    ) {
      own[name] = wanted as T[typeof name];
    }
  }
  return own;
}
