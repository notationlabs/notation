/**
 * Whether `holder[key]` is or contains an output that plan doesn't know yet,
 * such as the ID of a resource that deploy creates. Plan puts a getter in place
 * of such a value.
 *
 * `deriveParams` must not read it. Plan would then treat every derived param as
 * unknown, `AccountId` too, and show a replace that deploy never makes.
 */
export function isPending(holder: object, key: string): boolean {
  const property = Object.getOwnPropertyDescriptor(holder, key);
  if (!property) return false;
  if (property.get) return true;
  const { value } = property;
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).some((member) => isPending(value, member))
  );
}
