import { isPlainObject } from "@notation/resource";
import { observedJson, parsed } from "./shared";

/**
 * Returns the policy of the config if it means the same as the live one. API
 * Gateway can return a policy with escaped quotes, a single entry without its
 * list, and the short form `execute-api:/stage/GET/path` as a whole ARN.
 */
export function observedPolicy(
  live: string | undefined,
  config: string | undefined,
): string | undefined {
  if (!live) return undefined;
  return observedJson(unescaped(live), config, canonical);
}

function unescaped(policy: string): string {
  if (parsed(policy) !== undefined) return policy;
  const text = parsed(`"${policy}"`);
  return typeof text === "string" ? text : policy;
}

const SINGLE = new Set(["Action", "NotAction", "Resource", "NotResource"]);

function canonical(value: unknown, name = ""): unknown {
  if (Array.isArray(value)) {
    return value.length === 1 && SINGLE.has(name)
      ? canonical(value[0], name)
      : value.map((entry) => canonical(entry, name));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, canonical(entry, key)]),
    );
  }
  if (typeof value !== "string" || !/Resource$/.test(name)) return value;
  // The API's own ID stands between the account and the stage.
  return value.replace(
    /^arn:[^:]+:execute-api:[^:]*:[^:]*:[a-z0-9]+\//,
    "execute-api:/",
  );
}
