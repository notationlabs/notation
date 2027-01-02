import * as v from "valibot";
import {
  isPlainObject,
  isUnknownAfterApply,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { canonical } from "src/resources/utils/live-form";

// The access, security and lifecycle policies have the same fields, and differ
// only in their calls and in the document.

type PolicyObject = Record<string, unknown>;

/** The JSON document of a policy, as an object or a list of objects. */
export type OpenSearchServerlessPolicyDocument = PolicyObject | PolicyObject[];

export type PolicyKey<Type extends string> = { Type: Type; PolicyName: string };
export type PolicyUpdateParams = {
  Description?: string;
  Policy: OpenSearchServerlessPolicyDocument;
};
export type PolicySchema<Type extends string> = {
  Key: PolicyKey<Type>;
  CreateParams: PolicyKey<Type> & PolicyUpdateParams;
  UpdateParams: PolicyUpdateParams;
  ReadResult: {};
};

export const policyName = v.pipe(
  v.string(),
  v.minLength(3),
  v.maxLength(32),
  v.regex(
    /^[a-z][a-z0-9-]+$/,
    "Expected lowercase letters, digits and hyphens, and a letter first",
  ),
);

export const policyDescription = v.pipe(v.string(), v.maxLength(1000));

export const policyDocument = v.custom<OpenSearchServerlessPolicyDocument>(
  (value) =>
    Array.isArray(value)
      ? value.length > 0 && value.every(isPlainObject)
      : isPlainObject(value),
  "Expected the policy as an object or a list of objects, and not as JSON text",
);

type PolicyInput<Type> = {
  type: Type;
  name: string;
  description?: string;
  policy: string;
};

type LivePolicy = {
  name?: string;
  type?: string;
  description?: string;
  policy?: unknown;
  policyVersion?: string;
};

export type PolicyCalls<Type extends string> = {
  /** What to call the policy in errors. */
  label: string;
  /** Returns undefined if the answer says that no policy has the key. */
  get: (key: {
    type: Type;
    name: string;
  }) => Promise<LivePolicy | null | undefined>;
  create: (input: PolicyInput<Type>) => Promise<unknown>;
  update: (
    input: PolicyInput<Type> & { policyVersion: string },
  ) => Promise<unknown>;
  delete: (key: { type: Type; name: string }) => Promise<unknown>;
};

export function policyOperations<Type extends string>(
  calls: PolicyCalls<Type>,
) {
  const requestKey = (key: PolicyKey<Type>) => ({
    type: key.Type,
    name: key.PolicyName,
  });

  async function find(key: PolicyKey<Type>) {
    let live;
    try {
      live = await calls.get(requestKey(key));
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "not found") return undefined;
      throw mapToStandardError(error, { known });
    }
    if (!live) return undefined;
    // Without the document, deploy can't tell whether it has to change.
    if (live.policy == null || !live.policyVersion) {
      throw new Error(
        `AWS returned the ${calls.label} ${key.PolicyName} without its document or version`,
      );
    }
    return {
      description: live.description,
      document: live.policy as OpenSearchServerlessPolicyDocument,
      policyVersion: live.policyVersion,
    };
  }

  async function get(key: PolicyKey<Type>) {
    const live = await find(key);
    if (!live) {
      throw new ResourceNotFoundError(`The ${calls.label} was not found`);
    }
    return live;
  }

  const taken = (name: string) =>
    `Refusing to take over an existing ${calls.label} named ${name}. An interrupted deploy can have made it. If it is yours, delete it and deploy again. Otherwise choose another name.`;

  return {
    create: async (params: PolicyKey<Type> & PolicyUpdateParams) => {
      if (await find(params)) throw new Error(taken(params.PolicyName));
      try {
        await calls.create({
          ...requestKey(params),
          description: params.Description,
          policy: JSON.stringify(params.Policy),
        });
      } catch (error) {
        const known = matchError(error);
        // Another policy has the name, or is being created with it.
        if (known?.code === "ConflictException") {
          throw new Error(taken(params.PolicyName), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (
      key: PolicyKey<Type>,
      _context?: unknown,
      params?: Partial<PolicyUpdateParams>,
    ) => {
      const { description, document } = await get(key);
      const wanted = params?.Policy;
      return {
        Type: key.Type,
        PolicyName: key.PolicyName,
        // Deploy leaves a description alone that the config doesn't set.
        ...(params?.Description !== undefined && {
          Description: description ?? "",
        }),
        Policy: wanted && sameDocument(document, wanted) ? wanted : document,
      };
    },

    update: async (
      key: PolicyKey<Type>,
      _patch: unknown,
      params: PolicyUpdateParams,
    ) => {
      const live = await get(key);
      const description = params.Description ?? live.description;
      if (
        (description ?? "") === (live.description ?? "") &&
        sameDocument(live.document, params.Policy)
      ) {
        return;
      }
      try {
        // It isn't documented that AWS keeps what an update leaves out. With
        // the version, AWS refuses the update if the policy has changed since.
        await calls.update({
          ...requestKey(key),
          policyVersion: live.policyVersion,
          description,
          policy: JSON.stringify(params.Policy),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key: PolicyKey<Type>) => {
      try {
        await calls.delete(requestKey(key));
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (
      previous: Partial<PolicyUpdateParams>,
      desired: Partial<PolicyUpdateParams> | undefined,
    ) =>
      desired &&
      !isUnknownAfterApply(desired) &&
      previous.Description &&
      desired.Description === undefined
        ? `AWS doesn't say how to remove the description of a ${calls.label}. Set Description to another text instead.`
        : undefined,
  };
}

const NO_ORDER = new Set<string>();

/**
 * Whether two documents have the same rules. The order of rules, names and
 * principals in their lists has no meaning. Every other difference counts, such
 * as a member that only one of them has, because it can open access.
 */
const sameDocument = (
  a: OpenSearchServerlessPolicyDocument,
  b: OpenSearchServerlessPolicyDocument,
) => sameValue(canonical(a, NO_ORDER), canonical(b, NO_ORDER));
