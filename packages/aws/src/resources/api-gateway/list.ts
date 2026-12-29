import {
  matchError,
  type ClientMethod,
  type ErrorEntry,
} from "@notation/blueprints-core";
import { ResourceNotFoundError } from "@notation/resource";
import { mapToStandardError } from "src/resources/utils/errors";

/** Fetches pages of routes or authorizers belonging to the API. */
export function listInApi<T>(
  list: ClientMethod<{ ApiId: string; NextToken?: string }, T, ErrorEntry>,
  ApiId: string,
) {
  return async (NextToken: string | undefined) => {
    try {
      return await list({ ApiId, NextToken });
    } catch (error) {
      const known = matchError(error, list);
      // A missing continuation page leaves the search incomplete.
      if (NextToken === undefined && known?.kind === "not found") {
        throw new ResourceNotFoundError(
          `API Gateway API ${ApiId} was not found`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  };
}
