type Missing<T, L extends readonly T[]> = [Exclude<T, L[number]>] extends [
  never,
]
  ? unknown
  : { readonly "values that the list leaves out": Exclude<T, L[number]> };

/**
 * Returns a function that returns the list that it is given. The list fails
 * to compile when it leaves out a value of the union `T`, or has a value that
 * isn't in `T`. Use it for a list that must have every value of a client's
 * type, such as `v.picklist(everyValue<BucketJurisdiction>()(["default",
 * "eu", "us", "fedramp"]))`.
 *
 * It takes `T` in a call of its own, because TypeScript can't take `T` from
 * the caller and infer the list's type in the same call.
 */
export function everyValue<T extends string | number>() {
  return <const L extends readonly T[]>(values: L & Missing<T, L>): L => values;
}
