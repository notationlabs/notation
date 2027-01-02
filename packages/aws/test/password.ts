import { randomBytes } from "node:crypto";
import { sources } from "@notation/std/resources";

/**
 * Declares a source of a random password, which stays the same for the whole
 * run. Pass the `credentials.value` of it to a resource.
 */
export function randomPassword(id: string) {
  const key = `NE2E_${id.toUpperCase()}`;
  process.env[key] ??= randomBytes(16).toString("hex");
  return new sources.Env(id, { config: { key, version: "1" } });
}
