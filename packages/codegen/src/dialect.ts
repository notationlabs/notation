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

  /**
   * True when shared.ts will export the name: the draft writes shared.ts, or
   * the package's shared.ts already exports it.
   */
  hasShared(name: string): boolean;
};

export type PreparedDialect = {
  /** The functions of the service's shared.ts. */
  shared: SharedFunction[];
  call(call: Call): CallCode;
};

/** `export const name = (params) => returns;`, below a doc comment. */
export type SharedFunction = {
  name: string;
  doc: string;
  params: { name: string; type: string }[];
  returns: Expression;
};

export type CallCode = {
  /** The members of the operation's object, in order, after its name. */
  members: Member[];
  imports: Import[];
};

export type Member = {
  name: string;
  value: Expression;

  /** The member is a function of the operation's input, named `input`. */
  ofInput?: true;
};

/**
 * A TS expression, as source code or as the data that draft.ts writes as one:
 * - `template`: a template literal. A `text` part is literal text.
 * - `object`: an object literal with flat keys, after the spread expressions.
 * - `request`: an object literal from request paths, such as `a[0].b`.
 * - `call`: a call of a function that is in scope.
 * - `shared`: a call of a function of shared.ts.
 */
export type Expression =
  | string
  | { template: ({ text: string } | Expression)[] }
  | { object: [key: string, value: Expression][]; spread?: Expression[] }
  | { request: [value: Expression, path: string][] }
  | { call: string; args: Expression[] }
  | { shared: string; args: Expression[] };

/**
 * `import { names, type types } from "from"`, or `import * as namespace from
 * "from"`.
 */
export type Import = {
  from: string;
  names?: string[];
  types?: string[];
  namespace?: string;
};
