import {
  defineHttpSend,
  type ErrorMatcher as GenericErrorMatcher,
  type Failure,
  type HttpOperation,
  type OperationError as GenericOperationError,
} from "@notation/resource";
import {
  CloudflareApiError,
  cloudflare,
  cloudflareCreate,
} from "src/api/client";

export { accountId } from "src/api/client";

export type ErrorMatcher = GenericErrorMatcher<number>;
export type OperationError = GenericOperationError<ErrorMatcher>;

/** A Cloudflare API call, as the drafts of @notation/codegen write it. */
export type Operation = HttpOperation<number>;

export function failureOf(error: unknown): Failure<number> | undefined {
  if (!(error instanceof CloudflareApiError)) return undefined;
  return {
    status: error.status,
    errors: error.errors,
    mayHaveApplied: error.status >= 500,
  };
}

// The client handles rate limits, timeouts and network failures.
export const { send, sendCreate } = defineHttpSend<number>({
  request: ({ method, path, body, headers }) =>
    cloudflare(method, path, body as object | undefined, headers),
  failure: failureOf,
  create: cloudflareCreate,
});
