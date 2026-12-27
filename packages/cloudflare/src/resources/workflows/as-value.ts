import type { OutputRef } from "@notation/resource";

/**
 * Types a ref to an output of the Worker as its value, because the return type
 * of `deriveParams` has no refs. Deploy fills the ref in afterwards.
 *
 * Reading the output in `deriveParams` instead would go wrong for a Worker
 * that deploy replaces, because plan doesn't know its outputs. Plan would treat
 * every derived param as unknown, `AccountId` too, and plan a replace that
 * deploy never makes.
 */
export function asValue<T>(ref: OutputRef<T>): T {
  return ref as unknown as T;
}
