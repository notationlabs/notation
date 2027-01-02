/**
 * Whether the config sets a param, without reading it. In the config that
 * `deriveParams` gets, a credential and a value that deploy doesn't know yet
 * are getters, and reading one makes every derived param unknown.
 */
export function isSet(config: object, name: string): boolean {
  const property = Object.getOwnPropertyDescriptor(config, name);
  return Boolean(property?.get) || property?.value !== undefined;
}
