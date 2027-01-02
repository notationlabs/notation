import {
  forEachOutputRef,
  isCredentialRef,
  isPlainObject,
  type BaseResource,
} from "@notation/resource";

type AnyResourceClass = new (...args: any[]) => BaseResource;

/**
 * Returns the class with a constructor that throws if a param takes a
 * credential, except for the params in `allowed`. `reason` ends the message
 * and says why, and what to do instead.
 *
 * The constructor checks this because `rejectChange` doesn't run before the
 * first create, and the validators of a schema skip credentials.
 */
export function refuseCredentials<Class extends AnyResourceClass>(
  resourceClass: Class,
  { reason, allowed = [] }: { reason: string; allowed?: readonly string[] },
): Class {
  return class extends resourceClass {
    constructor(...args: any[]) {
      super(...args);
      for (const [param, value] of Object.entries(this.config)) {
        if (allowed.includes(param) || !takesCredential(value)) continue;
        throw new Error(
          `${param} of ${this.id} can't take a credential. ${reason}`,
        );
      }
    }
  };
}

// A param of another resource can also take a credential, and a ref to that
// param then stands for the credential too.
function takesCredential(value: unknown, seen = new Set<unknown>()): boolean {
  let found = false;
  forEachOutputRef(value, (ref) => {
    if (found || seen.has(ref)) return;
    seen.add(ref);
    found =
      isCredentialRef(ref) ||
      takesCredential(valueAt(ref.resource.config, ref.path), seen);
  });
  return found;
}

/** Follows the path until it ends or reaches another ref. */
const valueAt = (config: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>(
    (value, name) =>
      isPlainObject(value) || Array.isArray(value)
        ? (value as Record<PropertyKey, unknown>)[name]
        : value,
    config,
  );
