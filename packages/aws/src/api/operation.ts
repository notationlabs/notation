import {
  defineSend,
  type AnyOperation,
  type ErrorMatcher as GenericErrorMatcher,
  type Failure,
  type OperationError as GenericOperationError,
  type Sent,
} from "@notation/resource";
import {
  awsCallMayHaveTakenEffect,
  awsCreate,
} from "src/resources/utils/errors";

/** `code` is the exception's name, such as `ResourceNotFoundException`. */
export type ErrorMatcher = GenericErrorMatcher<string>;
export type OperationError = GenericOperationError<ErrorMatcher>;

/** An AWS SDK command, as the drafts of @notation/codegen write it. */
export type Operation = AnyOperation<string> & {
  readonly client: () => { send(command: any): Promise<unknown> };

  /** The SDK's command class, such as `CreateLogGroupCommand`. */
  readonly command: new (input: any) => unknown;
  readonly input: (input: any) => object;
};

// An error that the service answered with has the response's status. The
// SDK's retry middleware also adds `$metadata` to a network error or a
// timeout, but without a status.
export function failureOf(error: unknown): Failure<string> | undefined {
  if (!(error instanceof Error) || !("$metadata" in error)) return undefined;
  const metadata = error.$metadata as { httpStatusCode?: unknown } | undefined;
  const status = metadata?.httpStatusCode;
  if (typeof status !== "number") return undefined;
  return {
    status,
    errors: [{ code: error.name, message: error.message }],
    mayHaveApplied: awsCallMayHaveTakenEffect(error),
  };
}

// The service's client retries throttled and failed requests.
const runtime = defineSend<Operation, string>({
  call: (operation, input) =>
    operation.client().send(new operation.command(operation.input(input))),
  failure: failureOf,
  create: awsCreate,
});

export const send = runtime.send as <O extends Operation>(
  operation: O,
  input: Parameters<O["input"]>[0],
) => Promise<Sent<O>>;

export const sendCreate = runtime.sendCreate as <O extends Operation>(
  operation: O,
  input: Parameters<O["input"]>[0],
) => Promise<unknown>;
