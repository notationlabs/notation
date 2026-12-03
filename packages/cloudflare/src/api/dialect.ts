import type { DialectFactsOf } from "@notation/codegen/facts";
import type { ErrorMatcher } from "./operation";

/** How @notation/codegen drafts into this package. */
export const dialect = {
  encoding: { kind: "http" },
  errorCode: "number",
  nulls: true,
  runtimeParams: { account_id: "accountId" },
  result: "result",
} satisfies DialectFactsOf<ErrorMatcher, typeof import("./operation")>;
