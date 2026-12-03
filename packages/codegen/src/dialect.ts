import type {
  Blueprint,
  BlueprintError,
  Call,
  FieldIndex,
} from "./blueprint.ts";

/** Exact text, or a regex that the text must match. */
export type MessageMatcher = string | { matches: string };

/**
 * The parts of a draft that depend on how a provider's API is called. The
 * provider package has a runtime module that sends the calls. The dialect
 * writes the code that the runtime takes.
 */
export type Dialect = {
  /**
   * The module of the provider package that exports `send`, `sendCreate`
   * and the `Operation` type, such as `src/api/operation`.
   */
  runtime: string;

  /**
   * Whether the provider returns `null` for a member that has no value. The
   * draft then types the members of a result as nullable, and leaves out the
   * nulls with the runtime's `withoutNulls`.
   */
  nulls: boolean;

  /**
   * The params that the runtime knows, by the name of their field. The value
   * is the runtime's function that returns the param, such as `accountId`.
   */
  runtimeParams: Record<string, string>;

  /**
   * The path of a response member in the value that `send` returns. Throws
   * when `send` doesn't return the member.
   */
  responsePath(call: Call, path: string): string;

  /**
   * An error matcher of the runtime's `ErrorMatcher` type. `message` is set
   * when the error needs its message to be told apart from the other errors.
   */
  matcher(
    error: BlueprintError,
    message: MessageMatcher | undefined,
  ): Record<string, unknown>;

  /**
   * The code that every call of the service shares, which the dialect adds to
   * the service's shared module, by the name that the code exports.
   */
  shared(index: FieldIndex): Map<string, string>;

  /** The members of an operation's object that make its call. */
  call(context: CallContext): CallCode;
};

export type CallContext = {
  blueprint: Blueprint;
  index: FieldIndex;
  call: Call;

  /** The type of the operation's input, such as `CreateCustomDomainInput`. */
  inputType: string;

  /** The names that the package's shared module of the service exports. */
  sharedNames: Set<string>;
};

export type CallCode = {
  /** The members of the operation's object, each with its trailing comma. */
  members: string[];

  /** The import lines that the members need. */
  imports: string[];

  /** The names that the members need from the runtime module. */
  runtimeImports: string[];
};
