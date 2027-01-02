import { randomBytes } from "node:crypto";
import { describe } from "vitest";

/**
 * The Railway account that the tests can change. It has a variable of its own,
 * so that a token in the shell alone never runs the tests against the account
 * of whoever has that token.
 */
export const account = process.env.NOTATION_E2E_RAILWAY_ACCOUNT!;

const isSet = (name: string) => Boolean(process.env[name]);
const hasCredentials = ["RAILWAY_API_TOKEN", "RAILWAY_TOKEN"].some(isSet);

/** A `describe` that is skipped without the account or its credentials. */
export function describeE2e(name: string, tests: () => void): void {
  describe.skipIf(!account || !hasCredentials)(name, tests);
}

/**
 * Starts the name of everything that a test file creates, so that leftovers
 * can be found and two runs don't collide.
 */
export const runPrefix = `ne2e-${randomBytes(3).toString("hex")}`;
