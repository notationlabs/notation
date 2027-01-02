// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { GetConfigurationPolicyAssociationOutput } from "@notation/blueprints-aws-securityhub";
import { securityHubClient } from "src/resources/securityhub/client";
import { change, orMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { SecurityHubConfigurationPolicy } from "./security-hub-configuration-policy";
import { hubRead, isMissing } from "./shared";

const NAME = "SecurityHubConfigurationPolicyAssociation";

const id = v.pipe(v.string(), v.regex(/\S/));
const targetValue = v.union([
  /** An account of the organization. */
  v.strictObject({ AccountId: id }),
  /** An organizational unit, with all accounts in it. */
  v.strictObject({ OrganizationalUnitId: id }),
  /** The root, with all accounts of the organization. */
  v.strictObject({ RootId: id }),
]);

type Target = v.InferOutput<typeof targetValue>;
type Live = GetConfigurationPolicyAssociationOutput;
type Context = ResourceOperationContext | undefined;

export type SecurityHubConfigurationPolicyAssociationKey = {
  TargetId: string;
  TargetType: string;
};

export type SecurityHubConfigurationPolicyAssociationUpdateParams = {
  ConfigurationPolicyIdentifier: string;
};

export type SecurityHubConfigurationPolicyAssociationCreateParams =
  SecurityHubConfigurationPolicyAssociationUpdateParams & { Target: Target };

export type SecurityHubConfigurationPolicyAssociationSchema = {
  Key: SecurityHubConfigurationPolicyAssociationKey;
  CreateParams: SecurityHubConfigurationPolicyAssociationCreateParams;
  UpdateParams: SecurityHubConfigurationPolicyAssociationUpdateParams;
  ReadResult: {};
};

const securityHubConfigurationPolicyAssociation =
  resource<SecurityHubConfigurationPolicyAssociationSchema>({
    type: "aws/securityhub/SecurityHubConfigurationPolicyAssociation",
    provider: "@notation/aws/resources/securityhub",
    deletes: "the Security Hub settings of the accounts",
    untested: true,
    readLagsCreate: true,
    // AWS says to disassociate a policy from all targets before deleting it.
    blocksDeleteOf: [SecurityHubConfigurationPolicy.type],
  });

const securityHubConfigurationPolicyAssociationItems = {
  /** The ID of the account, organizational unit or root. */
  TargetId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** `ACCOUNT`, `ORGANIZATIONAL_UNIT` or `ROOT`. */
  TargetType: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The account, organizational unit or root that gets the policy. Set exactly one member. */
  Target: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: targetValue,
    rejectReplace: () =>
      "An association belongs to its Target. Set it back, or declare an association for the other target with another resource ID and remove this one.",
  },
  /** The UUID or the ARN of the policy, or `SELF_MANAGED_SECURITY_HUB` to let the accounts manage themselves. */
  ConfigurationPolicyIdentifier: {
    propertyType: "param",
    presence: "required",
    value: id,
  },
} as const;

/** How often the state before a change can still show after it. */
const STALE_READS = 5;

/** The associations that this process made, and whose first read is due. */
const created = new Set<string>();

/**
 * Untested. Replacement is disabled. Applies a configuration policy of Security
 * Hub CSPM to an account, an organizational unit or the root. Deploy reads the
 * association first, and refuses a target that has a policy of its own. If
 * someone else applies one between the two calls, deploy overwrites it.
 *
 * Follows the blueprint `aws/securityhub/configuration-policy-association` at
 * version 1.0.0.
 */
export const SecurityHubConfigurationPolicyAssociation =
  securityHubConfigurationPolicyAssociation
    .defineSchema(securityHubConfigurationPolicyAssociationItems)
    .defineOperations({
      create: async (params) => {
        const key = keyOf(params.Target);
        const existing = await orMissing(readApplied(key));
        if (existing) {
          throw new Error(
            `Refusing to take over ${nameOf(key)}, which already has the policy ${existing.ConfigurationPolicyId}. An interrupted deploy can have applied it. If you don't need it, disassociate it and deploy again.`,
          );
        }
        try {
          await associate(key, params.ConfigurationPolicyIdentifier);
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        created.add(key.TargetId);
        return key;
      },

      // Deploy records the association before this read, so the wait for a new
      // one is here. It stays recorded if it fails, and the next deploy sends
      // the policy again.
      read: async (key, context, params) => {
        const live = await readApplied(key);
        if (live.AssociationStatus === "PENDING") {
          throw waiting(`Security Hub to apply ${nameOf(key)}`, context);
        }
        const isNew = created.delete(key.TargetId);
        const failed = live.AssociationStatus === "FAILED";
        if (failed && isNew) throw failure(key, live);
        const wanted = params?.ConfigurationPolicyIdentifier;
        return {
          ...key,
          // Without its policy, deploy takes a failed association for a change.
          ConfigurationPolicyIdentifier: (failed
            ? null
            : wanted !== undefined && hasPolicy(live, wanted)
              ? wanted
              : live.ConfigurationPolicyId) as string,
        };
      },

      update: async (key, patch, params, _state, context) =>
        keepContext(context, async () => {
          if (!("ConfigurationPolicyIdentifier" in patch)) return;
          const policy = params.ConfigurationPolicyIdentifier;
          const live = await orMissing(readApplied(key));
          if (context?.sent) return checkUpdate(key, policy, live, context);
          await change(() => associate(key, policy));
          throw waiting(`Security Hub to apply ${nameOf(key)}`, context, {
            sent: true,
            before: live?.UpdatedAt?.toISOString() ?? null,
          });
        }),

      delete: async (key, _state, context) =>
        keepContext(context, async () => {
          const live = await orMissing(readApplied(key));
          if (!live) return;
          const reads = Number(context?.reads ?? 0);
          if (!context?.deleting) await disassociate(key, live);
          else if (
            live.AssociationStatus !== "PENDING" &&
            reads >= STALE_READS
          ) {
            throw new Error(
              `Security Hub accepted the request to disassociate ${nameOf(key)}, but the policy is still applied. ${live.AssociationStatusMessage ?? "It gave no reason."} Check it in the console, then try again.`,
            );
          }
          throw waiting(
            `Security Hub to disassociate ${nameOf(key)}`,
            context,
            { deleting: true, reads: reads + 1 },
          );
        }),

      rejectChange: (_previous, _desired, { replace }) =>
        replace
          ? `Replacing this ${NAME} would change the Security Hub settings of its accounts twice.`
          : undefined,
    });

export type SecurityHubConfigurationPolicyAssociationInstance = InstanceType<
  typeof SecurityHubConfigurationPolicyAssociation
>;

type Key = SecurityHubConfigurationPolicyAssociationKey;

const MEMBERS = {
  ACCOUNT: "AccountId",
  ORGANIZATIONAL_UNIT: "OrganizationalUnitId",
  ROOT: "RootId",
} as const;

function keyOf(target: Target): Key {
  for (const [TargetType, member] of Object.entries(MEMBERS)) {
    const TargetId = (target as Record<string, string>)[member];
    if (TargetId) return { TargetId, TargetType };
  }
  throw new Error("Target needs an AccountId, OrganizationalUnitId or RootId");
}

function targetOf({ TargetId, TargetType }: Key): Target {
  const member = MEMBERS[TargetType as keyof typeof MEMBERS];
  if (!member) throw new Error(`Unknown type of target ${TargetType}`);
  return { [member]: TargetId } as Target;
}

const nameOf = ({ TargetId, TargetType }: Key) =>
  `the policy of ${TargetType} ${TargetId}`;

/** Reads a policy that the target has itself. An inherited one doesn't count. */
async function readApplied(key: Key): Promise<Live> {
  const live = await hubRead(NAME, () =>
    securityHubClient().getConfigurationPolicyAssociation({
      Target: targetOf(key),
    }),
  );
  if (live.AssociationType === "INHERITED") {
    throw new ResourceNotFoundError(`${NAME} was not found`);
  }
  return live;
}

const associate = (key: Key, ConfigurationPolicyIdentifier: string) =>
  securityHubClient().startConfigurationPolicyAssociation({
    ConfigurationPolicyIdentifier,
    Target: targetOf(key),
  });

/** AWS returns the UUID of the policy, but also takes its ARN. */
const hasPolicy = (live: Live, identifier: string) =>
  live.ConfigurationPolicyId === identifier ||
  live.ConfigurationPolicyId === identifier.split("/").at(-1);

const failure = (key: Key, live: Live) =>
  new Error(
    `Security Hub couldn't apply ${nameOf(key)}. ${live.AssociationStatusMessage ?? "It gave no reason."} Fix the cause, then deploy again.`,
  );

/** Waits for the policy that an earlier attempt sent, and fails if it failed. */
function checkUpdate(
  key: Key,
  policy: string,
  live: Live | undefined,
  context: Context,
): void {
  const reads = Number(context?.reads ?? 0);
  const applied = live !== undefined && hasPolicy(live, policy);
  const unchanged =
    (live?.UpdatedAt?.toISOString() ?? null) === context?.before;
  const settled = live?.AssociationStatus === "SUCCESS";
  const stale = !applied || (unchanged && !settled);
  if (live?.AssociationStatus === "PENDING" || (stale && reads < STALE_READS)) {
    throw waiting(`Security Hub to apply ${nameOf(key)}`, context, {
      reads: reads + 1,
    });
  }
  if (live?.AssociationStatus === "FAILED") throw failure(key, live);
  if (!applied) {
    throw new Error(
      `Security Hub accepted the new policy, but ${nameOf(key)} is still ${live?.ConfigurationPolicyId ?? "missing"}. Check it in the console, then deploy again.`,
    );
  }
}

async function disassociate(key: Key, live: Live): Promise<void> {
  try {
    await securityHubClient().startConfigurationPolicyDisassociation({
      ConfigurationPolicyIdentifier: live.ConfigurationPolicyId,
      Target: targetOf(key),
    });
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
  }
}
