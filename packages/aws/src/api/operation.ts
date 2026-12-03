import {
  findOperationError,
  handleOperationError,
  matchesText,
  type ActionValue,
  type OperationError as GenericOperationError,
  type TextMatcher,
} from "@notation/resource";
import { awsCreate } from "src/resources/utils/errors";

/**
 * A rule that identifies an AWS error. `name` is the exception's name, such
 * as `ResourceNotFoundException`. Every constraint that the matcher has must
 * match.
 */
export type ErrorMatcher = {
  readonly name?: string;
  readonly status?: number;
  readonly message?: TextMatcher;
};

export type OperationError = GenericOperationError<ErrorMatcher>;

/** An AWS SDK command, as the drafts of @notation/codegen write it. */
export type Operation = {
  readonly name: string;

  /** Returns the SDK client of the service. */
  readonly client: () => { send(command: any): Promise<unknown> };

  /** The SDK's command class, such as `CreateLogGroupCommand`. */
  readonly command: new (input: any) => unknown;
  readonly input: (input: any) => object;

  /** Type-level only: the type of the operation's result. */
  readonly result?: unknown;
  readonly errors: readonly OperationError[];
};

type ResultOf<O extends Operation> = O extends { readonly result: infer R }
  ? R
  : unknown;

/** The members of an AWS SDK error that the matchers use. */
type ServiceError = Error & { $metadata?: { httpStatusCode?: number } };

/**
 * Sends the operation's command with the service's client, which retries
 * throttled and failed requests. An error that matches one of the
 * operation's errors gets that error's action.
 */
export async function send<O extends Operation>(
  operation: O,
  input: Parameters<O["input"]>[0],
): Promise<ResultOf<O> | ActionValue<O["errors"]>> {
  try {
    const command = new operation.command(operation.input(input));
    return (await operation.client().send(command)) as ResultOf<O>;
  } catch (error) {
    if (!isServiceError(error)) throw error;
    const status = error.$metadata?.httpStatusCode ?? 0;
    return handleOperationError(
      matchError(operation.errors, error),
      error,
      status >= 500,
    ) as ActionValue<O["errors"]>;
  }
}

/**
 * Sends a create. A failure that may have taken effect fails with
 * `ResourceCreationUnknownError`, so that deploy checks whether the resource
 * exists before it creates it again.
 */
export function sendCreate<O extends Operation>(
  operation: O,
  input: Parameters<O["input"]>[0],
): Promise<unknown> {
  return awsCreate(() => send(operation, input))();
}

export function matchError(
  errors: readonly OperationError[],
  error: ServiceError,
): OperationError | undefined {
  const status = error.$metadata?.httpStatusCode;
  return findOperationError(
    errors,
    (matcher) =>
      (matcher.name === undefined || matcher.name === error.name) &&
      (matcher.status === undefined || matcher.status === status) &&
      (matcher.message === undefined ||
        matchesText(matcher.message, error.message)),
  );
}

// An AWS SDK error has `$metadata`. A network error or a timeout doesn't.
function isServiceError(error: unknown): error is ServiceError {
  return error instanceof Error && "$metadata" in error;
}
