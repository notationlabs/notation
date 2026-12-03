import type { Blueprint, Call } from "./blueprint.ts";

/**
 * Turns a blueprint's calls into members of the package's `Operation` type,
 * as data. It reads what it needs from the blueprint once, and throws when it
 * can't draft the blueprint. The package's dialect facts pick the encoding.
 */
export type Encoding = (input: EncodingInput) => PreparedEncoding;

export type EncodingInput = {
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

export type PreparedEncoding = {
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
