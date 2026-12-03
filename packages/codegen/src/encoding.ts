import type { Blueprint, Call } from "./blueprint.ts";
import type { Expression } from "./expr.ts";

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
};

export type PreparedEncoding = {
  /** The functions of the service's shared.ts. */
  shared: SharedFunction[];

  /**
   * The members of the call's operation object, in order, after its name.
   * `available` holds the names that shared.ts exports: what the package's
   * shared.ts exports, or what the draft writes in it.
   */
  call(call: Call, available: ReadonlySet<string>): Member[];
};

/** `export const name = (params) => returns;`, below a doc comment. */
export type SharedFunction = {
  name: string;
  doc: string;
  params: { name: string; type: string }[];
  returns: Expression;
};

export type Member = {
  name: string;
  value: Expression;

  /** The member is a function of the operation's input, named `input`. */
  ofInput?: true;
};
