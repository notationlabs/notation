import {
  findOperationError,
  handleOperationError,
  matchesText,
  type ActionValue,
  type OperationError,
  type TextMatcher,
} from "./operation-errors";
import { definedStrings } from "./response-values";

/**
 * A rule that identifies an error in a failed call. Every constraint that
 * the matcher has must match. `Code` is the type of the provider's error
 * code, such as `number` for Cloudflare and `string` for AWS.
 */
export type ErrorMatcher<Code extends string | number> = {
  readonly code?: Code;
  readonly status?: number;
  readonly message?: TextMatcher;
};

/** What the provider answered a failed call with. */
export type Failure<Code extends string | number> = {
  status: number;

  /** A response can hold several errors. The matcher must match one. */
  errors: readonly { code?: Code; message: string }[];

  /** Whether the call may have taken effect, such as after a server error. */
  mayHaveApplied: boolean;
};

/** What every kind of operation has. Each kind adds how to make the call. */
export type AnyOperation<Code extends string | number> = {
  readonly name: string;

  /** Type-level only: the type of the operation's result. */
  readonly result?: unknown;
  readonly errors: readonly OperationError<ErrorMatcher<Code>>[];
};

export type ResultOf<O> = O extends { readonly result: infer R } ? R : unknown;

/** What `send` returns: the result, or the value of a `{ value }` action. */
export type Sent<O extends AnyOperation<any>> =
  ResultOf<O> | ActionValue<O["errors"]>;

/**
 * Returns the operation's error that matches one of the failure's errors. A
 * failure without errors is matched as one error with no code.
 */
export function matchFailure<Code extends string | number>(
  errors: readonly OperationError<ErrorMatcher<Code>>[],
  failure: Failure<Code>,
): OperationError<ErrorMatcher<Code>> | undefined {
  const items =
    failure.errors.length > 0
      ? failure.errors
      : [{ code: undefined, message: `HTTP ${failure.status}` }];

  return findOperationError(errors, (matcher) =>
    items.some(
      (item) =>
        (matcher.code === undefined || matcher.code === item.code) &&
        (matcher.status === undefined || matcher.status === failure.status) &&
        (matcher.message === undefined ||
          matchesText(matcher.message, item.message)),
    ),
  );
}

/**
 * Wraps a create so that a failure that may have taken effect fails with
 * `ResourceCreationUnknownError`. Deploy then checks whether the resource
 * exists before it creates it again.
 */
export type CreateWrapper = <Result>(
  create: () => Promise<Result>,
) => () => Promise<Result>;

/** What a provider gives `defineSend`: how it runs an operation. */
export type Runtime<Op, Code extends string | number> = {
  /** Makes the call and returns its result. */
  call(operation: Op, input: any): Promise<unknown>;

  /**
   * Reads an error that `call` threw. Returns `undefined` for an error that
   * is not an answer of the provider, such as a network failure. `send`
   * throws that error unchanged.
   */
  failure(error: unknown): Failure<Code> | undefined;
  create: CreateWrapper;
};

type InputOf<O, Key extends keyof O> = O[Key] extends (input: infer I) => any
  ? I
  : never;

/**
 * Returns the provider's `send` and `sendCreate`. A failed call that matches
 * one of the operation's errors gets that error's action.
 *
 * `InputKey` names a member of `Op` that is a function of the operation's
 * input, such as `path`. `send` takes the input type from that member.
 */
export function defineSend<
  Op extends AnyOperation<Code>,
  Code extends string | number,
  InputKey extends keyof Op,
>(runtime: Runtime<Op, Code>) {
  const send = async (operation: Op, input: unknown): Promise<unknown> => {
    try {
      return await runtime.call(operation, input);
    } catch (error) {
      const failure = runtime.failure(error);
      if (!failure) throw error;
      return handleOperationError(
        matchFailure(operation.errors, failure),
        error as Error,
        failure.mayHaveApplied,
      );
    }
  };

  const sendCreate = (operation: Op, input: unknown): Promise<unknown> =>
    runtime.create(() => send(operation, input))();

  return {
    send: send as <O extends Op>(
      operation: O,
      input: InputOf<O, InputKey>,
    ) => Promise<Sent<O>>,
    sendCreate: sendCreate as <O extends Op>(
      operation: O,
      input: InputOf<O, InputKey>,
    ) => Promise<unknown>,
  };
}

export type HttpMethod = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

/** An HTTP API call, as the drafts of @notation/codegen write it. */
export type HttpOperation<Code extends string | number> = AnyOperation<Code> & {
  readonly method: HttpMethod;
  readonly path: (input: any) => string;
  readonly headers?: (input: any) => Record<string, unknown>;
  readonly body?: (input: any) => unknown;
};

export type HttpRequest = {
  method: HttpMethod;
  path: string;

  /** The operation's headers that have a value. */
  headers: Record<string, string>;
  body: unknown;
};

/** What a provider with an HTTP API gives `defineHttpSend`. */
export type HttpRuntime<Code extends string | number> = {
  /**
   * Sends the request with the provider's client, and returns what the
   * operation's `result` type describes.
   */
  request(request: HttpRequest): Promise<unknown>;
  failure: Runtime<never, Code>["failure"];
  create: CreateWrapper;
};

/** Returns `send` and `sendCreate` for a provider with an HTTP API. */
export function defineHttpSend<Code extends string | number>(
  runtime: HttpRuntime<Code>,
) {
  return defineSend<HttpOperation<Code>, Code, "path">({
    failure: runtime.failure,
    create: runtime.create,
    call: (operation, input) =>
      runtime.request({
        method: operation.method,
        path: operation.path(input),
        headers: definedStrings(operation.headers?.(input) ?? {}),
        body: operation.body?.(input),
      }),
  });
}
