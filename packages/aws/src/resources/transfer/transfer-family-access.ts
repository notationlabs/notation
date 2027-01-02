// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { DescribeAccessOutput } from "@notation/blueprints-aws-transfer";
import { resource, sameValue } from "@notation/resource";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { isSet, knownValue } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { transferFamilyClient } from "./client";
import { roleArn, serverId } from "./shared";

const values = (
  await optionalPackage(
    "transfer",
    () => import("@notation/blueprints-aws-transfer/access"),
  )
).values;

const KIND = "TransferFamilyAccess";

const path = v.pipe(
  v.string(),
  v.maxLength(1024),
  v.regex(/^\//, "Expected a path that starts with /"),
);

const posixId = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(4_294_967_295),
);

const mappings = v.pipe(
  v.array(
    v.strictObject({
      /** The path that the user sees. */
      Entry: path,
      /** The path in S3 or EFS, such as `/shop-uploads/partners`. */
      Target: path,
      Type: v.optional(v.picklist(values["HomeDirectoryMappings[].Type"])),
    }),
  ),
  v.minLength(1),
  v.maxLength(50_000),
);

const posixProfile = v.strictObject({
  Uid: posixId,
  Gid: posixId,
  SecondaryGids: v.optional(v.pipe(v.array(posixId), v.maxLength(16))),
});

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export type TransferFamilyAccessKey = { ServerId: string; ExternalId: string };

export type TransferFamilyAccessUpdateParams = {
  Role: string;
  HomeDirectoryType: (typeof values)["HomeDirectoryType"][number];
  HomeDirectory?: string;
  HomeDirectoryMappings?: v.InferOutput<typeof mappings>;
  Policy?: string;
  PosixProfile?: v.InferOutput<typeof posixProfile>;
};

export type TransferFamilyAccessSchema = {
  Key: TransferFamilyAccessKey;
  CreateParams: TransferFamilyAccessKey & TransferFamilyAccessUpdateParams;
  UpdateParams: TransferFamilyAccessUpdateParams;
  ReadResult: {};
};

const transferFamilyAccess = resource<TransferFamilyAccessSchema>({
  type: "aws/transfer/TransferFamilyAccess",
  provider: "@notation/aws/resources/transfer",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const fixedParam = () =>
  "An access belongs to one group and one server. Declare another access with a new ID instead, and then remove this one.";

const transferFamilyAccessSchema = transferFamilyAccess.defineSchema({
  ServerId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: serverId,
    rejectReplace: fixedParam,
  },
  /** The security identifier (SID) of a group in the directory. */
  ExternalId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(256),
      v.regex(
        /^S-1-[\d-]+$/,
        "Expected the SID of a group, such as S-1-5-21-1",
      ),
    ),
    rejectReplace: fixedParam,
  },
  /** The role with which the group reaches S3 or EFS. */
  Role: { propertyType: "param", presence: "required", value: roleArn },
  /**
   * With `PATH`, the user sees the real paths of S3 or EFS from `HomeDirectory`.
   * With `LOGICAL`, the user sees only the paths in `HomeDirectoryMappings`.
   */
  HomeDirectoryType: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.HomeDirectoryType),
  },
  HomeDirectory: { propertyType: "param", presence: "optional", value: path },
  HomeDirectoryMappings: {
    propertyType: "param",
    presence: "optional",
    value: mappings,
  },
  /** An IAM policy as JSON that limits the role further. Only for S3. */
  Policy: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(2048),
      v.check(
        (text) => parsed(text) !== undefined,
        "Expected a policy as JSON",
      ),
    ),
  },
  /** The user and group IDs for EFS. */
  PosixProfile: {
    propertyType: "param",
    presence: "optional",
    value: posixProfile,
  },
} as const);

/**
 * Untested. Replacement is disabled. Lets a group of a Microsoft Active Directory
 * use a Transfer Family server. Deploy refuses an access that already exists.
 *
 * Follows the blueprint `aws/transfer/access` at version 1.0.0.
 */
export const TransferFamilyAccess = transferFamilyAccessSchema.defineOperations(
  {
    create: async (params) => {
      if (await orMissing(describe(params))) {
        throw new Error(exists(params));
      }
      const transfer = transferFamilyClient();
      try {
        await transfer.createAccess({
          ...keyOf(params),
          Role: params.Role,
          ...homeOf(params),
          Policy: params.Policy,
          PosixProfile: params.PosixProfile,
        });
      } catch (error) {
        const known = matchError(error);
        // A plain error, because deploy takes over a resource that is reported
        // as existing.
        if (known?.kind === "already exists") {
          throw new Error(exists(params), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      const live = await describe(key);
      return {
        ...key,
        HomeDirectoryType: live.HomeDirectoryType ?? "PATH",
        ...observedSettings(
          [
            "Role",
            "HomeDirectory",
            "HomeDirectoryMappings",
            "Policy",
            "PosixProfile",
          ],
          {
            ...live,
            // AWS can keep the settings of the type that isn't in use.
            ...homeOf(live as TransferFamilyAccessUpdateParams),
            Policy:
              params?.Policy !== undefined &&
              sameDocument(live.Policy, params.Policy)
                ? params.Policy
                : live.Policy,
          } as TransferFamilyAccessUpdateParams,
          params as TransferFamilyAccessUpdateParams | undefined,
        ),
      };
    },

    update: async (key, _patch, params) => {
      // It isn't documented what AWS does with a setting that a request leaves
      // out, and losing Policy would widen the access. So the request has every
      // setting, also those that someone added outside deploy.
      const live = await describe(key);
      await change(() =>
        transferFamilyClient().updateAccess({
          ...keyOf(key),
          Role: params.Role,
          ...homeOf(params),
          Policy: params.Policy ?? live.Policy,
          PosixProfile: (params.PosixProfile || live.PosixProfile) && {
            ...live.PosixProfile,
            ...params.PosixProfile,
          },
        } as Parameters<
          ReturnType<typeof transferFamilyClient>["updateAccess"]
        >[0]),
      );
    },

    delete: (key) =>
      remove(() => transferFamilyClient().deleteAccess(keyOf(key))),

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      const removed = (["Policy", "PosixProfile"] as const)
        .map((name) => removedMember(previous[name], desired[name], name))
        .find(Boolean);
      return removed
        ? `AWS doesn't say how to remove ${removed} from an access. Set it to the value that you want, or remove this access and declare another one.`
        : undefined;
    },

    deriveParams: ({ config }) => {
      const type = knownValue(config, "HomeDirectoryType");
      if (type === undefined) return {};
      const [needed, other] =
        type === "LOGICAL"
          ? (["HomeDirectoryMappings", "HomeDirectory"] as const)
          : (["HomeDirectory", "HomeDirectoryMappings"] as const);
      if (!isSet(config, needed) || isSet(config, other)) {
        throw new Error(
          `HomeDirectoryType ${type} needs ${needed}, and has no ${other}.`,
        );
      }
      return {};
    },
  },
);

export type TransferFamilyAccessInstance = InstanceType<
  typeof TransferFamilyAccess
>;

const keyOf = ({ ServerId, ExternalId }: TransferFamilyAccessKey) => ({
  ServerId,
  ExternalId,
});

/** Returns only the home directory settings that the type uses. */
const homeOf = ({
  HomeDirectoryType = "PATH",
  HomeDirectory,
  HomeDirectoryMappings,
}: Partial<TransferFamilyAccessUpdateParams>) => ({
  HomeDirectoryType,
  HomeDirectory: HomeDirectoryType === "PATH" ? HomeDirectory : undefined,
  HomeDirectoryMappings:
    HomeDirectoryType === "LOGICAL" ? HomeDirectoryMappings : undefined,
});

const sameDocument = (live: string | undefined, wanted: string) =>
  live !== undefined &&
  parsed(live) !== undefined &&
  sameValue(parsed(live), parsed(wanted));

const exists = ({ ServerId, ExternalId }: TransferFamilyAccessKey) =>
  `The group ${ExternalId} already has access to the server ${ServerId}, and Notation can't confirm that this deployment gave it. If an earlier deploy was interrupted, it may have done so. Check the access in AWS Transfer Family, and delete it only if it is yours.`;

async function describe(
  key: TransferFamilyAccessKey,
): Promise<NonNullable<DescribeAccessOutput["Access"]>> {
  const { Access } = await readOrMissing(KIND, () =>
    transferFamilyClient().describeAccess(keyOf(key)),
  );
  return Access;
}
