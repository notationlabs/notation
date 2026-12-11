import { vi } from "vitest";
import {
  AwsError,
  type ErrorEntry,
  type Lambda,
} from "@notation/blueprints-aws-lambda";
import { lambdaClient } from "src/resources/utils/aws-clients";

type Method = {
  [K in keyof Lambda]: Lambda[K] extends (...args: any[]) => unknown
    ? K
    : never;
}[keyof Lambda];

export type LambdaCall = { method: Method; input: any };

const methods: Method[] = [
  "createFunction",
  "getFunction",
  "updateFunctionConfiguration",
  "updateFunctionCode",
  "deleteFunction",
  "tagResource",
  "untagResource",
  "putFunctionCodeSigningConfig",
  "getFunctionCodeSigningConfig",
  "deleteFunctionCodeSigningConfig",
  "putFunctionConcurrency",
  "getFunctionConcurrency",
  "deleteFunctionConcurrency",
  "addPermission",
  "removePermission",
  "getPolicy",
  "createEventSourceMapping",
  "getEventSourceMapping",
  "updateEventSourceMapping",
  "deleteEventSourceMapping",
  "listEventSourceMappings",
];

/**
 * Replaces the methods of the Lambda client. A method answers with what its
 * function in `answers` returns or throws, or with `{}`. Returns the calls
 * that were made, in order.
 */
export function mockLambda(
  answers: Partial<Record<Method, (input: any) => unknown>> = {},
): LambdaCall[] {
  const lambda = lambdaClient();
  const calls: LambdaCall[] = [];
  for (const method of methods) {
    vi.spyOn(lambda as Record<Method, any>, method).mockImplementation(
      async (input: unknown) => {
        calls.push({ method, input });
        return answers[method] ? answers[method](input) : {};
      },
    );
  }
  return calls;
}

/**
 * Makes the error that the client's method for `call` throws for an answer
 * that matched `matched`, as the client would.
 */
export function lambdaError(
  Class: typeof AwsError,
  call: string,
  details: { code: string; message: string; status?: number },
  matched?: ErrorEntry,
): AwsError {
  return new Class({
    service: "lambda",
    call,
    status: 400,
    ...details,
    matched,
  });
}
