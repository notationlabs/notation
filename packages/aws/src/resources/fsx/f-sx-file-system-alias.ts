// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { DescribeFileSystemAliasesOutput } from "@notation/blueprints-aws-fsx";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { fSxClient } from "./client";
import { FSxFileSystem } from "./f-sx-file-system";
import { fsxId } from "./shared";

const NAME = "FSxFileSystemAlias";

export type FSxFileSystemAliasKey = { FileSystemId: string; Name: string };

export type FSxFileSystemAliasSchema = {
  Key: FSxFileSystemAliasKey;
  CreateParams: FSxFileSystemAliasKey;
  UpdateParams: {};
  ReadResult: {};
};

const fSxFileSystemAlias = resource<FSxFileSystemAliasSchema>({
  type: "aws/fsx/FSxFileSystemAlias",
  provider: "@notation/aws/resources/fsx",
  deletes: "access of the clients that use the name",
  untested: true,
  // AWS also accepts a name that someone else attached.
  requireCreateResult: true,
  blocksDeleteOf: [FSxFileSystem.type],
});

const fSxFileSystemAliasSchema = fSxFileSystemAlias.defineSchema({
  /** The ID of a file system of the type `WINDOWS`. */
  FileSystemId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: fsxId("fs"),
  },
  /** The DNS name, such as `files.corp.example.com`, in lowercase. */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.minLength(4),
      v.maxLength(253),
      v.regex(
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
        "Expected a full DNS name in lowercase, such as files.corp.example.com",
      ),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. Another DNS name of a Windows file system.
 * Create fails when the file system has the name, and deploy doesn't take it
 * over. Delete succeeds when the name or the file system is already gone.
 *
 * Clients also need a DNS record and the service principal names of the name in
 * Active Directory.
 *
 * Follows the blueprint `aws/fsx/file-system-alias` at version 1.0.0.
 */
export const FSxFileSystemAlias = fSxFileSystemAliasSchema.defineOperations({
  create: async (key) => {
    const existing = await findAlias(key);
    if (existing) {
      throw new Error(
        `${nameOf(key)} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have done so. Check the aliases of the file system in AWS. Remove the name there and deploy again only if nothing uses it.`,
      );
    }
    const fsx = fSxClient();
    try {
      await fsx.associateFileSystemAliases({
        FileSystemId: key.FileSystemId,
        Aliases: [key.Name],
      });
    } catch (error) {
      const known = matchError(error, fsx.associateFileSystemAliases);
      throw mapToStandardCreateError(error, { known });
    }
  },

  read: async (key, context) => {
    const alias = await findAlias(key);
    // The list can lack a new name for a moment.
    if (!alias) throw new ResourceNotFoundError(`${NAME} was not found`);
    checkState(
      nameOf(key),
      alias.Lifecycle,
      {
        changing: ["CREATING", "DELETING"],
        failed: ["CREATE_FAILED", "DELETE_FAILED"],
      },
      context,
    );
    return { FileSystemId: key.FileSystemId, Name: key.Name };
  },

  // AWS refuses to remove a name that isn't there, so this looks for it first.
  delete: (key, _state, context) =>
    keepContext(context, async () => {
      const alias = await orMissing(findAlias(key));
      if (!alias) return;
      if (alias.Lifecycle === "CREATING") {
        throw waiting(`${nameOf(key)}, which is CREATING`, context);
      }
      if (!context?.deleting && alias.Lifecycle !== "DELETING") {
        const fsx = fSxClient();
        try {
          await fsx.disassociateFileSystemAliases({
            FileSystemId: key.FileSystemId,
            Aliases: [key.Name],
          });
        } catch (error) {
          const known = matchError(error, fsx.disassociateFileSystemAliases);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
      } else if (alias.Lifecycle === "DELETE_FAILED") {
        throw new Error(
          `AWS couldn't remove ${nameOf(key)}. Check it in AWS, then try again.`,
        );
      }
      throw waiting(`AWS to remove ${nameOf(key)}`, context, {
        deleting: true,
      });
    }),
});

export type FSxFileSystemAliasInstance = InstanceType<
  typeof FSxFileSystemAlias
>;

type Alias = DescribeFileSystemAliasesOutput["Aliases"][number];

const nameOf = ({ FileSystemId, Name }: FSxFileSystemAliasKey) =>
  `the alias ${Name} of the file system ${FileSystemId}`;

/** Throws if the file system is missing. */
const findAlias = ({
  FileSystemId,
  Name,
}: FSxFileSystemAliasKey): Promise<Alias | undefined> =>
  readOrMissing(NAME, () =>
    findEntry(
      async (NextToken) => {
        const page = await fSxClient().describeFileSystemAliases({
          FileSystemId,
          NextToken,
        });
        return { entries: page.Aliases, next: page.NextToken };
      },
      (entry) => [entry.Name?.toLowerCase()],
      [Name],
    ),
  );
