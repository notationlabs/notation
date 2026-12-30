/**
 * Sets an entry of a map that has free keys. An assignment to the key
 * `__proto__` sets the prototype of the map, or does nothing, and adds no key.
 */
export function setEntry<T>(
  map: Record<string, T>,
  key: string,
  value: T,
): void {
  if (key !== "__proto__") {
    map[key] = value;
    return;
  }
  Object.defineProperty(map, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}
