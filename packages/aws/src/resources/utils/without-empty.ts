/**
 * Returns an object that AWS has read without the members that are `{}`, which
 * is how some reads return a member that isn't set.
 */
export function withoutEmpty<T extends object>(value: T | undefined) {
  if (!value) return value;
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, member]) =>
        typeof member !== "object" ||
        member === null ||
        Array.isArray(member) ||
        Object.keys(member).length > 0,
    ),
  ) as T;
}
