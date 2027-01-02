import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import * as v from "valibot";
import { mapToStandardError } from "src/resources/utils/errors";

// What RDSDBProxyTarget and RDSDBProxyTargetGroup share.

/** The only target group of a proxy. RDS makes it with the proxy. */
export const TargetGroupName = "default";

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const proxyName = v.pipe(
  v.string(),
  v.maxLength(63),
  v.regex(
    /^[A-Za-z](-?[A-Za-z0-9])*$/,
    "Expected letters, digits and single hyphens, starting with a letter and not ending with a hyphen",
  ),
);

// `aws/rds/db-proxy-target` has this code without the ending `Fault` that the
// SDK adds, so the client doesn't match it.
const missingInstance = (error: unknown) =>
  errorMetadata(error)?.code === "DBInstanceNotFoundFault";

/** Whether the proxy, its group or its target doesn't exist. */
export function isMissing(error: unknown): boolean {
  return !missingInstance(error) && matchError(error)?.kind === "not found";
}

/** Returns every entry of a list that RDS returns in pages. */
export async function allEntries<Entry>(
  page: (
    Marker: string | undefined,
  ) => Promise<{ entries: Entry[] | undefined; next: string | undefined }>,
): Promise<Entry[]> {
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let marker: string | undefined;
  do {
    const result = await page(marker);
    entries.push(...(result.entries ?? []));
    marker = result.next || undefined;
    if (marker && seen.has(marker)) {
      throw new Error("RDS returned the same page of a list again");
    }
    if (marker) seen.add(marker);
  } while (marker);
  return entries;
}

export const notFound = (kind: string, cause?: unknown) =>
  new ResourceNotFoundError(`${kind} was not found`, { cause });

/**
 * Returns the error that makes deploy send a change again that RDS refused,
 * because the proxy is changing. Otherwise returns the standard error. A
 * target and the settings of its group can change at the same time.
 */
export function changeError(proxy: string, error: unknown): unknown {
  if (errorMetadata(error)?.code === "InvalidDBProxyStateFault") {
    return new ResourceOperationPendingError(
      `Waiting for the proxy ${proxy} to accept a change: ${messageOf(error)}`,
      { retryAfterMs: 20_000, cause: error },
    );
  }
  return mapToStandardError(error);
}
