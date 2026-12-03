import type {
  Blueprint,
  BlueprintError,
  Call,
  FieldIndex,
} from "./blueprint.ts";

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

  /** Code for the service's shared.ts, by the name that it exports. */
  shared(index: FieldIndex): Map<string, string>;

  /** The operation's members that say how to send its call. */
  call(context: CallContext): CallCode;
};

export type CallContext = {
  blueprint: Blueprint;
  index: FieldIndex;
  call: Call;

  /** Such as `CreateCustomDomainInput`. */
  inputType: string;

  /** The names that the service's shared.ts exports. */
  sharedNames: Set<string>;
};

export type CallCode = {
  /** Lines of the operation's object literal, such as `  method: "GET",`. */
  members: string[];

  /** Such as `import * as sdk from "@aws-sdk/client-cloudwatch-logs";`. */
  imports: string[];

  /** Names to import from the runtime, such as `query`. */
  runtimeImports: string[];
};
