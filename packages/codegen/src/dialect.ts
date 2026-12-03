import type { Blueprint, BlueprintError, Call } from "./blueprint.ts";

/** A message to match exactly, or a regex in `matches`. */
export type MessageMatcher = string | { matches: string };

/**
 * The provider-specific part of a draft. To draft into another provider
 * package, add its dialect to dialects/index.ts.
 */
export type Dialect = {
  /**
   * The module that drafts import `send`, `sendCreate` and `Operation` from,
   * such as `src/api/operation`.
   */
  runtime: string;

  /** Whether the provider returns `null` for a member without a value. */
  nulls: boolean;

  /**
   * Fields that the runtime supplies, and the runtime function that returns
   * each, such as `{ account_id: "accountId" }`.
   */
  runtimeParams: Record<string, string>;

  /**
   * Maps a blueprint response path to its path in what `send` returns, such as
   * `result.id` to `id`. Throws when `send` doesn't return it.
   */
  responsePath(call: Call, path: string): string;

  /**
   * The runtime's `ErrorMatcher` for the error, such as `{ code: 10052 }`.
   * `message` is set when the code doesn't identify the error.
   */
  matcher(
    error: BlueprintError,
    message: MessageMatcher | undefined,
  ): Record<string, unknown>;

  /**
   * Reads what the dialect needs from the blueprint, once. Throws when the
   * dialect can't draft the blueprint.
   */
  prepare(input: DialectInput): PreparedDialect;
};

export type DialectInput = {
  blueprint: Blueprint;

  /** The TS type of a field's value in a request, such as `string`. */
  fieldType(path: string): string;

  /** Whether the call refuses a request without the field. */
  requiredBy(path: string, call: string): boolean;

  /** False when the package's shared.ts exists and lacks the export. */
  hasShared(name: string): boolean;
};

export type PreparedDialect = {
  /** Code for the service's shared.ts, by the name that it exports. */
  shared: Map<string, string>;

  /** Such as `CreateCustomDomainInput` for `inputType`. */
  call(call: Call, inputType: string): CallCode;
};

export type CallCode = {
  /** The operation's members, in order, as a name and a TS expression. */
  members: [name: string, expression: string][];
  imports: Import[];

  /** The exports of shared.ts that the members use. */
  shared: string[];
};

/** `import { ...names } from "from"`, or `import * as namespace from "from"`. */
export type Import = { from: string; names?: string[]; namespace?: string };
