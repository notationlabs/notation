// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { DescribeCreateAccountStatusOutput } from "@notation/blueprints-aws-organizations";
import { orMissing } from "src/resources/utils/calls";
import { findEntry } from "src/resources/utils/find-entry";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { organizationsClient } from "./client";
import {
  change,
  create,
  createStatus,
  parentIdValue,
  read,
  readTags,
  remove,
  setTags,
} from "./shared";

const NAME = "OrganizationsAccount";

const NO_CHOICE =
  'Notation takes an AWS account out of your organization only if your code says how. Set OnDelete to "CLOSE" to close the account, which loses everything in it, or to "REMOVE" to keep it as an account of its own. Deploy that change first, and then delete the account.';

export type OrganizationsAccountKey = { Id: string };

export type OrganizationsAccountUpdateParams = {
  ParentId: string;
  Tags?: Tags;
  OnDelete?: "CLOSE" | "REMOVE";
};

export type OrganizationsAccountCreateParams =
  OrganizationsAccountUpdateParams & {
    Email: string;
    Name: string;
    RoleName?: string;
    IamUserAccessToBilling?: "ALLOW" | "DENY";
  };

export type OrganizationsAccountReadResult = { Arn: string };

export type OrganizationsAccountSchema = {
  Key: OrganizationsAccountKey;
  CreateParams: OrganizationsAccountCreateParams;
  UpdateParams: OrganizationsAccountUpdateParams;
  ReadResult: OrganizationsAccountReadResult;
};

const organizationsAccount = resource<OrganizationsAccountSchema>({
  type: "aws/organizations/OrganizationsAccount",
  provider: "@notation/aws/resources/organizations",
  deletes: ({ OnDelete }) =>
    OnDelete === "REMOVE"
      ? "place in the organization"
      : "AWS account with everything in it",
  untested: true,
  // The blueprint doesn't say how soon a read finds a new account.
  readLagsCreate: true,
});

/** AWS returns neither, or lets someone change it in the account itself. */
const fixed = (name: string) => () =>
  `Deploy can only set ${name} when it creates the account. Leave the value in your code as it is, also if you changed it in the account.`;

const organizationsAccountSchema = organizationsAccount.defineSchema({
  /** The 12 digits of the account. */
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The address of the account's owner. No other AWS account can use it. */
  Email: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    sensitive: true,
    rejectReplace: fixed("Email"),
    value: v.pipe(
      v.string(),
      v.minLength(6),
      v.maxLength(64),
      v.regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Expected an email address"),
    ),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    sensitive: true,
    rejectReplace: fixed("Name"),
    value: v.pipe(
      v.string(),
      v.regex(/^[\u0020-\u007E]{1,50}$/, "Expected 1 to 50 ASCII characters"),
    ),
  },
  /**
   * The role with which the management account can administer the new account.
   * AWS chooses the name if this is unset.
   */
  RoleName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: fixed("RoleName"),
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,64}$/,
        "Expected 1 to 64 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  /** Whether IAM users can see the bills, if they have the permissions. */
  IamUserAccessToBilling: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: fixed("IamUserAccessToBilling"),
    value: v.picklist(["ALLOW", "DENY"]),
  },
  /**
   * The root or the organizational unit that holds the account. AWS creates an
   * account in the root, and deploy then moves it.
   */
  ParentId: {
    propertyType: "param",
    presence: "required",
    value: parentIdValue,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /**
   * What a delete does. `CLOSE` closes the account and loses everything in it.
   * `REMOVE` takes it out of the organization. Deploy and destroy refuse to
   * delete the account while this is unset.
   */
  OnDelete: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["CLOSE", "REMOVE"]),
  },
  Arn: { propertyType: "computed", presence: "required", value: v.string() },
} as const);

/**
 * Untested. Replacement is disabled. An AWS account in an organization. Deploy
 * never takes over an account that it didn't create. A delete needs `OnDelete`.
 *
 * Follows the blueprint `aws/organizations/account` at version 1.0.0.
 */
export const OrganizationsAccount = organizationsAccountSchema.defineOperations(
  {
    create: (params, context) =>
      keepContext(context, async () => {
        const created = createdKey(context);
        const Id = created ?? (await createAccount(params, context));
        // Without the earlier context, whose waits were for the account.
        await finishCreate(NAME, Id, created ? context : undefined, () =>
          moveAccount(Id, params.ParentId),
        );
        return { Id };
      }),

    // Email and Name are left out, because both can change in the account.
    read: async ({ Id }, _context, params) => {
      checkCreated(NAME, Id);
      const { Arn, State } = await describe(Id);
      const closing = State === "PENDING_CLOSURE" || State === "CLOSED";
      // With CLOSE, the account can leave the code without another deploy.
      if (closing && params?.OnDelete !== "CLOSE") {
        throw new Error(
          `Someone closed the account ${Id}, and its state is ${State}. AWS keeps it for 90 days, and then deletes it for good. If it should stay closed, set OnDelete to "CLOSE" and deploy with --no-drift-detection, and then remove it from your code.`,
        );
      }
      return {
        Id,
        Arn,
        ParentId: await parentOf(Id),
        Tags: await readTags(Id),
      };
    },

    update: async ({ Id }, patch, params) => {
      if ("ParentId" in patch) await moveAccount(Id, params.ParentId);
      if ("Tags" in patch) await setTags(Id, params.Tags ?? {});
    },

    delete: ({ Id }, { OnDelete }, context) =>
      keepContext(context, async () => {
        const live = await orMissing(describe(Id));
        if (!live || live.State === "CLOSED") return;
        if (OnDelete === undefined) {
          throw new ResourceDeletionRefusedError(NO_CHOICE);
        }
        const organizations = organizationsClient();
        if (OnDelete === "REMOVE") {
          await remove(
            () =>
              organizations.removeAccountFromOrganization({ AccountId: Id }),
            "AWS removes an account only if it is at least four days old, has billing and contact information of its own, and is no delegated administrator.",
          );
          return;
        }
        if (live.State !== "PENDING_CLOSURE" && !context?.closing) {
          await closeAccount(Id);
        }
        throw waiting(`AWS to close the account ${Id}`, context, {
          closing: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) return "Replacing an AWS account loses everything in it.";
      return !desired && previous.OnDelete === undefined
        ? NO_CHOICE
        : undefined;
    },
  },
);

export type OrganizationsAccountInstance = InstanceType<
  typeof OrganizationsAccount
>;

type Status = DescribeCreateAccountStatusOutput["CreateAccountStatus"];

/** Asks for an account, and returns its ID once AWS has made it. */
async function createAccount(
  params: OrganizationsAccountCreateParams,
  context: ResourceOperationContext | undefined,
): Promise<string> {
  const organizations = organizationsClient();
  const { requestId } = context ?? {};
  let status: Status;
  if (typeof requestId === "string") {
    status = (
      await createStatus(
        `the request ${requestId} for an account`,
        context,
        () =>
          organizations.describeCreateAccountStatus({
            CreateAccountRequestId: requestId,
          }),
      )
    ).CreateAccountStatus;
  } else {
    status = (
      await create(() =>
        organizations.createAccount({
          Email: params.Email,
          AccountName: params.Name,
          RoleName: params.RoleName,
          IamUserAccessToBilling: params.IamUserAccessToBilling,
          Tags: tagList(params.Tags, "Key", "Value"),
        }),
      )
    ).CreateAccountStatus;
  }
  if (status?.State === "FAILED") {
    throw new Error(
      status.FailureReason === "EMAIL_ALREADY_EXISTS"
        ? "AWS made no account, because another AWS account uses the email address. If an earlier deploy stopped while AWS made this account, look for it in AWS Organizations. Notation doesn't take it over."
        : `AWS made no account, for the reason ${status.FailureReason}.`,
    );
  }
  if (status?.State === "SUCCEEDED" && status.AccountId) {
    return status.AccountId;
  }
  const id = status?.Id ?? requestId;
  if (!id) {
    throw new ResourceCreationUnknownError(
      "AWS returned no request for the new account. Look for the account in AWS Organizations before you deploy again.",
    );
  }
  throw waiting(`AWS to make the account of the request ${id}`, context, {
    requestId: id,
  });
}

const describe = async (Id: string) =>
  (
    await read(NAME, () =>
      organizationsClient().describeAccount({ AccountId: Id }),
    )
  ).Account;

async function parentOf(ChildId: string): Promise<string> {
  // An account has one parent, so any entry is the wanted one.
  const parent = await change(() =>
    findEntry(
      async (NextToken) => {
        const page = await organizationsClient().listParents({
          ChildId,
          NextToken,
        });
        return { entries: page.Parents, next: page.NextToken };
      },
      () => [ChildId],
      [ChildId],
    ),
  );
  if (!parent?.Id) {
    throw new Error(
      `Organizations returned no parent of the account ${ChildId}`,
    );
  }
  return parent.Id;
}

async function moveAccount(
  AccountId: string,
  DestinationParentId: string,
): Promise<void> {
  const SourceParentId = await parentOf(AccountId);
  if (SourceParentId === DestinationParentId) return;
  await change(() =>
    organizationsClient().moveAccount({
      AccountId,
      SourceParentId,
      DestinationParentId,
    }),
  );
}

const closeAccount = (AccountId: string) =>
  remove(
    () => organizationsClient().closeAccount({ AccountId }),
    "The account is still open. AWS limits how many accounts you can close in 30 days and at a time, and only closes accounts of an organization with all features.",
  );
