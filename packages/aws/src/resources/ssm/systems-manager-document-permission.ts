// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { systemsManagerClient } from "./client";
import { documentCalls } from "./errors";
import { SystemsManagerDocument } from "./systems-manager-document";

const NAME = "SystemsManagerDocumentPermission";

/** What the calls take in place of an account ID to share with everyone. */
const EVERYONE = "All";

/** How many accounts a call can add or remove. */
const BATCH = 20;

export type SystemsManagerDocumentPermissionKey = { Name: string };

export type SystemsManagerDocumentPermissionUpdateParams = {
  AccountIds?: string[] | null;
  Public?: true | null;
};

export type SystemsManagerDocumentPermissionCreateParams =
  SystemsManagerDocumentPermissionKey &
    SystemsManagerDocumentPermissionUpdateParams;

export type SystemsManagerDocumentPermissionSchema = {
  Key: SystemsManagerDocumentPermissionKey;
  CreateParams: SystemsManagerDocumentPermissionCreateParams;
  UpdateParams: SystemsManagerDocumentPermissionUpdateParams;
  ReadResult: {};
};

/**
 * Untested. Replacement is disabled. The accounts that can use a Systems Manager
 * document. It is the whole list, so deploy removes an account that someone else
 * added. Create fails if the document is already shared. Only `Public: true`
 * shares the document with every account.
 *
 * Follows the blueprint `aws/ssm/document-permission` at version 1.0.0.
 */
export const SystemsManagerDocumentPermission =
  resource<SystemsManagerDocumentPermissionSchema>({
    type: "aws/ssm/SystemsManagerDocumentPermission",
    provider: "@notation/aws/resources/ssm",
    deletes: "access of other accounts to the document",
    untested: true,
    requireCreateResult: true,
    // AWS refuses to delete a document that is shared.
    blocksDeleteOf: [SystemsManagerDocument.type],
  })
    .defineSchema({
      /** The name of a document of this account. */
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.pipe(
          v.string(),
          v.regex(
            /^[a-zA-Z0-9_\-.]{3,128}$/,
            "Expected the name of a document, with 3 to 128 letters, digits and _ - .",
          ),
        ),
      },
      AccountIds: {
        propertyType: "param",
        presence: "optional",
        value: v.nullable(
          v.pipe(
            v.array(
              v.pipe(
                v.string(),
                v.regex(
                  /^\d{12}$/,
                  "Expected the 12 digits of an account ID. To share the document with every account, set Public to true instead",
                ),
              ),
            ),
            v.minLength(1),
            v.maxLength(1_000),
            v.check(
              (ids) => new Set(ids).size === ids.length,
              "Expected each account once",
            ),
          ),
        ),
        // So that deploy notices when someone else shares a public document.
        default: null,
      },
      /** `true` lets every AWS account read and run the document. */
      Public: {
        propertyType: "param",
        presence: "optional",
        value: v.nullable(v.literal(true)),
        // So that deploy notices when someone else makes the document public.
        default: null,
      },
    } as const)
    .defineOperations({
      create: async (params, context) => {
        const { Name } = params;
        const wanted = wantedIds(params);
        if (!createdKey(context)) {
          const shared = await orMissing(sharedWith(Name));
          if (!shared) {
            throw new Error(`The document ${Name} doesn't exist.`);
          }
          if (shared.length > 0) {
            throw new Error(
              `The document ${Name} is already shared with ${describe(shared)}, and Notation can't confirm that this deployment did that. Stop sharing the document in Systems Manager, and deploy again. The accounts lose access until then.`,
            );
          }
          await documentCalls.create(() =>
            modify(Name, "AccountIdsToAdd", wanted.slice(0, BATCH)),
          );
        }
        if (wanted.length > BATCH) {
          await finishCreate(NAME, Name, context, () => share(Name, wanted));
        }
      },

      read: async ({ Name }, _context, params) => {
        checkCreated(NAME, Name);
        const live = await sharedWith(Name);
        if (live.length === 0) {
          throw new ResourceNotFoundError(`${NAME} was not found`);
        }
        const accounts = live.filter((id) => id !== EVERYONE);
        const read = {
          Name,
          AccountIds: accounts.length > 0 ? accounts : null,
          Public: live.includes(EVERYONE) ? (true as const) : null,
        };
        return inConfigOrder(read, params, ["AccountIds"]);
      },

      update: ({ Name }, _patch, params) => share(Name, wantedIds(params)),

      // Stops all sharing, because AWS doesn't delete a shared document.
      delete: async ({ Name }) => {
        if (await orMissing(sharedWith(Name))) await share(Name, []);
      },

      rejectChange: (_previous, desired) =>
        !desired || isUnknownAfterApply(desired)
          ? undefined
          : wrongChoice(desired),
    });

export type SystemsManagerDocumentPermissionInstance = InstanceType<
  typeof SystemsManagerDocumentPermission
>;

const wrongChoice = ({
  AccountIds,
  Public,
}: SystemsManagerDocumentPermissionUpdateParams) =>
  Boolean(AccountIds) === Boolean(Public)
    ? "Sharing a document needs either AccountIds, or Public: true to share it with every AWS account."
    : undefined;

function wantedIds(
  params: SystemsManagerDocumentPermissionUpdateParams,
): string[] {
  const problem = wrongChoice(params);
  if (problem) throw new Error(problem);
  return params.Public ? [EVERYONE] : params.AccountIds!;
}

const describe = (ids: string[]) =>
  ids.includes(EVERYONE) ? "every AWS account" : `${ids.length} accounts`;

/** Returns the accounts that have access, or `All`. */
async function sharedWith(Name: string): Promise<string[]> {
  const ids = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await documentCalls.read(`The document ${Name}`, () =>
      systemsManagerClient().describeDocumentPermission({
        Name,
        PermissionType: "Share",
        NextToken,
      }),
    );
    for (const id of page.AccountIds ?? []) {
      ids.add(id.toLowerCase() === "all" ? EVERYONE : id);
    }
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return [...ids];
}

/**
 * Shares the document with just the wanted accounts. Removes access first,
 * because a document can't be both public and shared with some accounts.
 */
async function share(Name: string, wanted: string[]): Promise<void> {
  const live = await sharedWith(Name);
  const batches = {
    AccountIdsToRemove: live.filter((id) => !wanted.includes(id)),
    AccountIdsToAdd: wanted.filter((id) => !live.includes(id)),
  };
  for (const list of ["AccountIdsToRemove", "AccountIdsToAdd"] as const) {
    const ids = batches[list];
    for (let i = 0; i < ids.length; i += BATCH) {
      await documentCalls.change(() =>
        modify(Name, list, ids.slice(i, i + BATCH)),
      );
    }
  }
}

const modify = (
  Name: string,
  list: "AccountIdsToAdd" | "AccountIdsToRemove",
  ids: string[],
) =>
  systemsManagerClient().modifyDocumentPermission({
    Name,
    PermissionType: "Share",
    ...(list === "AccountIdsToAdd"
      ? { AccountIdsToAdd: ids }
      : { AccountIdsToRemove: ids }),
  });
