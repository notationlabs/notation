/**
 * What a provider package says about itself, as data, in its
 * `src/api/dialect.ts`. The draft of a blueprint reads nothing else about the
 * provider.
 *
 * This module has no imports, since tsc in the provider package would follow
 * them.
 */
export type DialectFacts = {
  /** How the package's `Operation` type holds a call. */
  encoding:
    | { kind: "http" }
    | {
        kind: "aws-sdk";

        /**
         * The package's module that exports each service's client, such as
         * `src/resources/utils/aws-clients`.
         */
        clientModule: string;

        /** The SDK package and the client of each service, by its name. */
        services: Record<string, { sdkPackage: string; client: string }>;
      };

  /** The type of `code` in the package's `ErrorMatcher`. */
  errorCode: "string" | "number";

  /** Whether the provider returns `null` for a member without a value. */
  nulls?: boolean;

  /**
   * Fields that the runtime supplies, and the function of `src/api/operation`
   * that returns each, such as `{ account_id: "accountId" }`.
   */
  runtimeParams?: Record<string, string>;

  /**
   * The member of the response that `send` returns, such as `result`. Left
   * out when `send` returns the whole response.
   */
  result?: string;
};

type CodeName<Code> = Code extends number ? "number" : "string";

type StringFunctionName<Runtime> = {
  [K in keyof Runtime]: Runtime[K] extends () => string ? K : never;
}[keyof Runtime];

/**
 * `DialectFacts` that agree with the package's runtime, so that tsc in the
 * package checks them. `Matcher` is the package's `ErrorMatcher`, and
 * `Runtime` is `typeof import("./operation")`.
 */
export type DialectFactsOf<
  Matcher extends { code?: unknown },
  Runtime,
> = DialectFacts & {
  errorCode: CodeName<NonNullable<Matcher["code"]>>;
  runtimeParams?: Record<string, StringFunctionName<Runtime>>;
};
