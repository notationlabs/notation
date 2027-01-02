import crypto from "node:crypto";
import { isCredentialRef, isDerived, isOutputRef } from "@notation/resource";
import { scrubError, valueScrubber } from "@notation/utils";

/**
 * The log options that are kept as they are, so that a plan can show them.
 * They configure `awslogs`, except for the last two, which every driver
 * takes, and can't hold a secret. Every other option is hidden.
 */
const VISIBLE_OPTIONS = new Set([
  "awslogs-group",
  "awslogs-region",
  "awslogs-stream-prefix",
  "awslogs-create-group",
  "awslogs-datetime-format",
  "awslogs-multiline-pattern",
  "mode",
  "max-buffer-size",
]);

// Both maps are only in memory. Create looks up the value that a hash in the
// params stands for, and a command that computes a hash again reuses it.
const valueOfHash = new Map<string, string>();
const hashOfValue = new Map<string, string>();

// A hash takes about 20 ms, because a guess at a short value would otherwise
// be cheap to check. A higher cost would slow down each command of an app
// with a hundred variables by several seconds.
const SCRYPT_OPTIONS = { N: 2 ** 13, r: 8, p: 1 };

/** The salt gives two resources with the same value different hashes. */
function hide(salt: string[], value: string): string {
  // Code can construct a resource again from its config, which has hashes.
  if (valueOfHash.has(value)) return value;
  const key = JSON.stringify([...salt, value]);
  let hash = hashOfValue.get(key);
  if (!hash) {
    const digest = crypto.scryptSync(
      value,
      JSON.stringify(salt),
      16,
      SCRYPT_OPTIONS,
    );
    hash = `hidden:${digest.toString("hex")}`;
    hashOfValue.set(key, hash);
    valueOfHash.set(hash, value);
  }
  return hash;
}

/** Applies `change` now, or once deploy knows the value of a ref. */
function mapInput(value: unknown, change: (value: unknown) => unknown) {
  return isDerived(value) || (isOutputRef(value) && value.kind === "output")
    ? value.map(change)
    : change(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !isOutputRef(value)
  );
}

/**
 * Returns `config` with a hash in place of each environment variable and log
 * option that can hold a secret. State records the config and the params of a
 * resource, and the values must be in neither. A changed value has another
 * hash, so deploy registers a new revision.
 *
 * The errors here never contain a value, as those of the schema can.
 */
export function hideContainerValues<C>(id: string, config: C): C {
  const hideValue = (kind: string, name: unknown, instead: string) => {
    const subject = `The ${kind} ${typeof name === "string" ? name : "without a name"} of ${id}`;
    return (value: unknown) => {
      if (isCredentialRef(value)) {
        throw new Error(
          `${subject} can't take a credential, because each new version of it would replace the task definition. Store the secret in Secrets Manager or SSM Parameter Store, and give its ARN in ${instead}.`,
        );
      }
      if (typeof value !== "string") {
        throw new Error(
          `${subject} must be a string, not ${value === null ? "null" : typeof value}.`,
        );
      }
      return hide([id, kind, typeof name === "string" ? name : ""], value);
    };
  };

  const hideVariable = (variable: unknown) => {
    if (!isObject(variable)) {
      throw new Error(
        `Each entry of an environment of ${id} must be an object with a name and a value.`,
      );
    }
    // Any other member is left out, since it could hold the value under a
    // misspelt name.
    const { name, value } = variable;
    return {
      name,
      value: mapInput(
        value,
        hideValue("environment variable", name, "secrets"),
      ),
    };
  };

  const hideEnvironment = (environment: unknown) => {
    if (environment === undefined) return undefined;
    if (!Array.isArray(environment)) {
      throw new Error(
        `The environment of a container of ${id} must be a list of objects with a name and a value.`,
      );
    }
    return environment.map((variable) => mapInput(variable, hideVariable));
  };

  const hideOptions = (options: unknown) => {
    if (options === undefined) return undefined;
    if (!isObject(options)) {
      throw new Error(
        `The options of a logConfiguration of ${id} must be an object.`,
      );
    }
    return Object.fromEntries(
      Object.entries(options).map(([name, value]) => [
        name,
        VISIBLE_OPTIONS.has(name)
          ? value
          : mapInput(value, hideValue("log option", name, "secretOptions")),
      ]),
    );
  };

  const hideIn =
    (member: string, change: (value: unknown) => unknown) =>
    (holder: unknown) =>
      isObject(holder) && holder[member] !== undefined
        ? { ...holder, [member]: mapInput(holder[member], change) }
        : holder;

  const hideLogs = hideIn("logConfiguration", hideIn("options", hideOptions));
  const hideVariables = hideIn("environment", hideEnvironment);
  const hideContainers = (containers: unknown) =>
    Array.isArray(containers)
      ? containers.map((container) =>
          mapInput(container, (value) => hideLogs(hideVariables(value))),
        )
      : containers;

  return hideIn("ContainerDefinitions", hideContainers)(config) as C;
}

type Container = {
  environment?: { name: string; value: string }[];
  logConfiguration?: { options?: Record<string, string> };
};

/**
 * Returns the containers to send to ECS, with the values that the hashes in
 * `containers` stand for, and a function that removes these values from an
 * error of the call.
 */
export function revealContainerValues<C extends Container>(
  containers: C[],
): { containers: C[]; scrub: <E>(error: E) => E } {
  const revealed = new Set<string>();
  const reveal = (subject: string, hash: string) => {
    const value = valueOfHash.get(hash);
    if (value === undefined) {
      throw new Error(
        `The value of the ${subject} changed after this deploy computed its params. Start a new deploy.`,
      );
    }
    revealed.add(value);
    return value;
  };
  const shown = containers.map((container) => {
    const { environment, logConfiguration } = container;
    const options = logConfiguration?.options;
    return {
      ...container,
      ...(environment && {
        environment: environment.map(({ name, value }) => ({
          name,
          value: reveal(`environment variable ${name}`, value),
        })),
      }),
      ...(options && {
        logConfiguration: {
          ...logConfiguration,
          options: Object.fromEntries(
            Object.entries(options).map(([name, value]) => [
              name,
              VISIBLE_OPTIONS.has(name)
                ? value
                : reveal(`log option ${name}`, value),
            ]),
          ),
        },
      }),
    };
  });
  const scrub = valueScrubber(revealed);
  return { containers: shown, scrub: (error) => scrubError(error, scrub) };
}
