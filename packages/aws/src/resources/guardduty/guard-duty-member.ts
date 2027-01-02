// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { GetMembersOutput } from "@notation/blueprints-aws-guardduty";
import { guardDutyClient } from "src/resources/guardduty/client";
import { change } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { accountIdValue, detectorExists, ifPresent } from "./shared";

const NAME = "GuardDutyMember";

export type GuardDutyMemberKey = { DetectorId: string; AccountId: string };

export type GuardDutyMemberUpdateParams = {
  Invite?: boolean;
  Message?: string;
  DisableEmailNotification?: boolean;
  Monitoring?: "ENABLED" | "DISABLED";
};

export type GuardDutyMemberSchema = {
  Key: GuardDutyMemberKey;
  CreateParams: GuardDutyMemberKey & {
    Email: string;
  } & GuardDutyMemberUpdateParams;
  UpdateParams: GuardDutyMemberUpdateParams;
  ReadResult: { RelationshipStatus?: string };
};

const guardDutyMember = resource<GuardDutyMemberSchema>({
  type: "aws/guardduty/GuardDutyMember",
  provider: "@notation/aws/resources/guardduty",
  deletes: "administrator's access to the findings of the account",
  requireCreateResult: true,
  untested: true,
  readLagsCreate: true,
});

const guardDutyMemberSchema = guardDutyMember.defineSchema({
  /** The detector of the account that administers GuardDuty. */
  DetectorId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(300)),
  },
  /** The account that becomes a member. */
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: accountIdValue,
  },
  /** The email address of the member account. */
  Email: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
  },
  /**
   * Whether to invite the account, which then has to accept. Only for an account
   * outside the AWS organization.
   */
  Invite: { propertyType: "param", presence: "optional", value: v.boolean() },
  /** The text of the invitation. A later change has no effect. */
  Message: { propertyType: "param", presence: "optional", value: v.string() },
  /** Whether AWS sends the invitation without an email. */
  DisableEmailNotification: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * Whether GuardDuty monitors the member. Without it, deploy leaves this as it
   * is.
   */
  Monitoring: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["ENABLED", "DISABLED"]),
  },
  /** The state, such as `Invited` or `Enabled`. */
  RelationshipStatus: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. An account whose findings the administrator
 * of GuardDuty sees. Create fails when the account is a member already, and
 * deploy doesn't take it over. Delete disassociates the account first.
 *
 * Follows the blueprint `aws/guardduty/member` at version 1.0.0.
 */
export const GuardDutyMember = guardDutyMemberSchema.defineOperations({
  create: (params, context) =>
    keepContext(context, async () => {
      const { DetectorId, AccountId } = params;
      if (!createdKey(context)) await createMember(params);
      await finishCreate(NAME, nameOf(params), context, () =>
        invite({ DetectorId, AccountId }, params),
      );
    }),

  read: async (key, _context, params) => {
    checkCreated(NAME, nameOf(key));
    const live = await readMember(key);
    const monitoring = monitoringOf(live);
    return {
      DetectorId: key.DetectorId,
      AccountId: key.AccountId,
      // Only an invitation that is missing counts. Nothing takes one back.
      ...(params?.Invite && { Invite: isInvited(live) }),
      ...(params?.Monitoring && monitoring && { Monitoring: monitoring }),
      RelationshipStatus: live.RelationshipStatus,
    };
  },

  update: (key, patch, params, _state, context) =>
    keepContext(context, async () => {
      if ("Invite" in patch && !isInvited(await readMember(key))) {
        await invite(key, params);
      }
      if ("Monitoring" in patch && params.Monitoring) {
        await setMonitoring(key, params.Monitoring, context);
      }
    }),

  delete: async (key) => {
    const live = await findMember(key);
    if (!live) return;
    const client = guardDutyClient();
    if (monitoringOf(live)) {
      await changeMember(key, "disassociate", (request) =>
        client.disassociateMembers(request),
      );
    }
    await changeMember(key, "delete", (request) =>
      client.deleteMembers(request),
    );
  },

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? `Replacing this ${NAME} would take the account away from its administrator.`
      : undefined,
});

export type GuardDutyMemberInstance = InstanceType<typeof GuardDutyMember>;

type Member = NonNullable<GetMembersOutput["Members"]>[number];

const nameOf = ({ DetectorId, AccountId }: GuardDutyMemberKey) =>
  `${DetectorId}/${AccountId}`;

/** Undefined unless the account is associated with the administrator. */
function monitoringOf(
  live: Member,
): GuardDutyMemberUpdateParams["Monitoring"] | undefined {
  if (live.RelationshipStatus === "Enabled") return "ENABLED";
  if (live.RelationshipStatus === "Disabled") return "DISABLED";
  return undefined;
}

/** An account of the organization needs no invitation once it is associated. */
const isInvited = (live: Member): boolean =>
  Boolean(live.InvitedAt) || monitoringOf(live) !== undefined;

async function findMember({
  DetectorId,
  AccountId,
}: GuardDutyMemberKey): Promise<Member | undefined> {
  const client = guardDutyClient();
  const exists = () => detectorExists(DetectorId);
  const output = await ifPresent(
    () => client.getMembers({ DetectorId, AccountIds: [AccountId] }),
    exists,
  );
  if (!output) return undefined;
  const found = output.Members?.find((entry) => entry.AccountId === AccountId);
  if (found) return found;
  // GetMembers gives the same kind of answer for an account that it couldn't
  // read and for one that isn't a member, so only the list shows which it is.
  return (await ifPresent(
    () =>
      findEntry(
        async (NextToken) => {
          const page = await client.listMembers({
            DetectorId,
            OnlyAssociated: "false",
            NextToken,
          });
          return { entries: page.Members, next: page.NextToken };
        },
        (entry) => [entry.AccountId],
        [AccountId],
      ),
    exists,
  )) as Member | undefined;
}

async function readMember(key: GuardDutyMemberKey): Promise<Member> {
  const member = await findMember(key);
  if (!member) throw new ResourceNotFoundError(`${NAME} was not found`);
  return member;
}

type Answer = {
  UnprocessedAccounts?: { AccountId?: string; Result?: string }[] | null;
};

/** GuardDuty reports an account that it refuses in an answer without an error. */
function checkProcessed(AccountId: string, action: string, output: Answer) {
  const [refused] = output.UnprocessedAccounts ?? [];
  if (!refused) return;
  throw new Error(
    `GuardDuty didn't ${action} the member ${AccountId}: ${refused.Result ?? "it gave no reason"}`,
  );
}

async function createMember(
  params: GuardDutyMemberSchema["CreateParams"],
): Promise<void> {
  const { DetectorId, AccountId, Email, Monitoring } = params;
  if (Monitoring === "DISABLED") {
    throw new Error(
      `GuardDuty monitors a new member. Deploy ${AccountId} without Monitoring first, and then set it to "DISABLED".`,
    );
  }
  if (await findMember(params)) {
    throw new Error(
      `Refusing to take over the account ${AccountId}, which is already a GuardDuty member. GuardDuty adds the accounts of an organization by itself if its configuration says so. An interrupted deploy can have added it too. If it should be in your code, remove it in GuardDuty and deploy again.`,
    );
  }
  let output;
  try {
    output = await guardDutyClient().createMembers({
      DetectorId,
      AccountDetails: [{ AccountId, Email }],
    });
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
  checkProcessed(AccountId, "create", output);
}

async function invite(
  { DetectorId, AccountId }: GuardDutyMemberKey,
  { Invite, Message, DisableEmailNotification }: GuardDutyMemberUpdateParams,
): Promise<void> {
  if (!Invite) return;
  const output = await change(() =>
    guardDutyClient().inviteMembers({
      DetectorId,
      AccountIds: [AccountId],
      Message,
      DisableEmailNotification,
    }),
  );
  checkProcessed(AccountId, "invite", output);
}

async function setMonitoring(
  key: GuardDutyMemberKey,
  wanted: "ENABLED" | "DISABLED",
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const { DetectorId, AccountId } = key;
  const live = await readMember(key);
  const current = monitoringOf(live);
  if (current === wanted) return;
  if (!current) {
    // GuardDuty starts to monitor an account when it accepts the invitation.
    if (wanted === "ENABLED") return;
    throw new Error(
      `GuardDuty can't stop monitoring ${AccountId}, whose state is ${live.RelationshipStatus}. The account has to accept the invitation first.`,
    );
  }
  if (context?.monitoring !== wanted) {
    const client = guardDutyClient();
    const request = { DetectorId, AccountIds: [AccountId] };
    const output = await change<Answer>(() =>
      wanted === "ENABLED"
        ? client.startMonitoringMembers(request)
        : client.stopMonitoringMembers(request),
    );
    checkProcessed(
      AccountId,
      wanted === "ENABLED" ? "start to monitor" : "stop monitoring",
      output,
    );
  }
  throw waiting(`GuardDuty to change the member ${AccountId}`, context, {
    monitoring: wanted,
  });
}

/** Makes a call that removes the member. Succeeds if it is already gone. */
async function changeMember(
  key: GuardDutyMemberKey,
  action: string,
  call: (request: {
    DetectorId: string;
    AccountIds: string[];
  }) => Promise<Answer>,
): Promise<void> {
  const { DetectorId, AccountId } = key;
  const output = await ifPresent(
    () => call({ DetectorId, AccountIds: [AccountId] }),
    () => detectorExists(DetectorId),
  );
  if (!output?.UnprocessedAccounts?.length) return;
  if (!(await findMember(key))) return;
  try {
    checkProcessed(AccountId, action, output);
  } catch (error) {
    throw new ResourceDeletionRefusedError(
      `${(error as Error).message} If the organization's configuration turns GuardDuty on for ALL accounts, set it to NEW or NONE first.`,
      { cause: error },
    );
  }
}
