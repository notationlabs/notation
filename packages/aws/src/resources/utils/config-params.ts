export { isSet } from "src/resources/utils/is-set";

/**
 * Returns the value of a param in the config that `deriveParams` receives, or
 * undefined if it isn't known yet, such as an output of another resource.
 */
export const knownValue = <Config extends object, Name extends keyof Config>(
  config: Config,
  name: Name,
): Config[Name] | undefined =>
  Object.getOwnPropertyDescriptor(config, name)?.value;

/**
 * Throws if the config gives a secret as plain text, which would end up in the
 * state. A credential is a getter in the config that `deriveParams` receives,
 * and so is a value that deploy doesn't know yet, which it checks later.
 */
export function refusePlainSecret(
  config: object,
  name: string,
  label = name,
): void {
  const value = Object.getOwnPropertyDescriptor(config, name)?.value;
  if (value === undefined) return;
  throw new Error(
    `${label} must be a credential, such as the credentials.value of a secret. Notation would store plain text in its state.`,
  );
}
