import { errorMetadata, matchError } from "@notation/blueprints-core";
import { callsByCode } from "src/resources/utils/calls-by-code";

// The blueprints record the status 403, 404 or 429 for these errors, but Systems
// Manager can answer with 400, and the client then doesn't recognise them.
const KINDS: Record<string, "not found" | "retry" | "refused"> = {
  AssociatedInstances: "refused",
  AssociationDoesNotExist: "not found",
  DoesNotExistException: "not found",
  InvalidDocumentOperation: "refused",
  ParameterNotFound: "not found",
  TooManyUpdates: "retry",
};

/** Returns what a failed call means, by the code of the error if it is listed. */
export function knownError(error: unknown) {
  const kind = KINDS[errorMetadata(error)?.code ?? ""];
  return kind ? { kind } : matchError(error);
}

/** Makes the calls of Systems Manager, which know these errors. */
export const ssmCalls = callsByCode(KINDS);

/** The same for a part of a document, which is gone with the document. */
export const documentCalls = callsByCode({
  ...KINDS,
  InvalidDocument: "not found",
});
