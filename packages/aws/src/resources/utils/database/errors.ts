import { errorMetadata, matchError } from "@notation/blueprints-core";

// The blueprints of RDS and Neptune record these errors with the codes of the
// API, without the ending `Fault`. The client compares them with the names that
// the SDK gives them, so it doesn't recognise them.
const KINDS: Record<
  string,
  "not found" | "already exists" | "refused" | "retry"
> = {
  DBInstanceAlreadyExistsFault: "already exists",
  DBInstanceNotFoundFault: "not found",
  DBParameterGroupAlreadyExistsFault: "already exists",
  DBParameterGroupNotFoundFault: "not found",
  DBSnapshotAlreadyExistsFault: "already exists",
  InsufficientDBInstanceCapacityFault: "retry",
  InvalidDBInstanceStateFault: "refused",
  InvalidDBParameterGroupStateFault: "refused",
};

/** Returns what a failed call means, by the code of the error if it is listed. */
export function knownError(error: unknown) {
  const kind = KINDS[errorMetadata(error)?.code ?? ""];
  return kind ? { kind } : matchError(error);
}
