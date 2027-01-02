// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  sameValue,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateNamespaceInput,
  GetNamespaceOutput,
  UpdateNamespaceInput,
} from "@notation/blueprints-aws-redshift-serverless";
import type { NamespaceLogExports } from "@notation/blueprints-aws-redshift-serverless/namespace";
import {
  assertApplied,
  isSet,
  withoutUndefined,
} from "src/resources/utils/database/database";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { redshiftServerlessClient } from "./client";
import {
  assertOurs,
  nameTaken,
  readTags,
  rejectRemoval,
  sendDelete,
  sendInTurn,
  serverlessName,
  settled,
  writeTags,
  type Change,
} from "./shared";

const values = (
  await optionalPackage(
    "redshift-serverless",
    () => import("@notation/blueprints-aws-redshift-serverless/namespace"),
  )
).values;

export type RedshiftServerlessNamespaceKey = { NamespaceName: string };

export type RedshiftServerlessNamespaceUpdateParams = {
  AdminUsername?: string;
  AdminUserPassword?: string;
  ManageAdminPassword?: boolean;
  AdminPasswordSecretKmsKeyId?: string;
  KmsKeyId?: string;
  DefaultIamRoleArn?: string;
  IamRoles?: string[];
  LogExports?: NamespaceLogExports[];
  IdentityConfiguration?: NonNullable<
    CreateNamespaceInput["identityConfiguration"]
  >;
  FinalSnapshotName?: string;
  FinalSnapshotRetentionPeriod?: number;
  SkipFinalSnapshot?: boolean;
  Tags?: Tags;
};

export type RedshiftServerlessNamespaceCreateParams =
  RedshiftServerlessNamespaceKey &
    RedshiftServerlessNamespaceUpdateParams & {
      DbName?: string;
      RedshiftIdcApplicationArn?: string;
    };

export type RedshiftServerlessNamespaceReadResult = {
  NamespaceArn: string;
  NamespaceId: string;
  AdminPasswordSecretArn?: string;
};

export type RedshiftServerlessNamespaceSchema = {
  Key: RedshiftServerlessNamespaceKey;
  CreateParams: RedshiftServerlessNamespaceCreateParams;
  UpdateParams: RedshiftServerlessNamespaceUpdateParams;
  ReadResult: RedshiftServerlessNamespaceReadResult;
};

type LiveNamespace = GetNamespaceOutput["namespace"];

/** The settings that a read returns. */
const OBSERVED = [
  "AdminUsername",
  "ManageAdminPassword",
  "AdminPasswordSecretKmsKeyId",
  "KmsKeyId",
  "DefaultIamRoleArn",
  "IamRoles",
  "LogExports",
  "IdentityConfiguration",
] as const;

/**
 * The params that config can stop setting. `rejectPasswordChange` checks those
 * of the password.
 */
const RESETS = [
  "AdminUserPassword",
  "ManageAdminPassword",
  "AdminPasswordSecretKmsKeyId",
  "FinalSnapshotName",
  "FinalSnapshotRetentionPeriod",
  "SkipFinalSnapshot",
  "Tags",
];

const fixed = (name: string) => () =>
  `Redshift can't change ${name} of a namespace, and a replacement would lose its data. Keep the value. To change it, declare a namespace with another ID and name, and move the data to it.`;

const arn = (service: string) =>
  v.pipe(
    v.string(),
    v.regex(
      new RegExp(`^arn:[^:]+:${service}:`),
      `Expected an ARN of ${service}`,
    ),
  );

/** The ID or the ARN of a key. AWS returns no alias, so none is accepted. */
const kmsKey = v.pipe(
  v.string(),
  v.regex(
    /^(arn:[^:]+:kms:[^:]+:\d{12}:key\/)?[A-Za-z0-9-]+$/,
    "Expected the ID or the ARN of a KMS key, and not an alias",
  ),
);

const redshiftServerlessNamespace = resource<RedshiftServerlessNamespaceSchema>(
  {
    type: "aws/redshift-serverless/RedshiftServerlessNamespace",
    provider: "@notation/aws/resources/redshift-serverless",
    deletes: ({ FinalSnapshotName }) =>
      FinalSnapshotName
        ? `data (after the final snapshot ${FinalSnapshotName}) and recovery points`
        : "data (without a final snapshot) and recovery points",
    requireCreateResult: true,
    untested: true,
  },
);

const redshiftServerlessNamespaceSchema =
  redshiftServerlessNamespace.defineSchema({
    NamespaceName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: serverlessName,
      rejectReplace: fixed("NamespaceName"),
    },
    /** The name of the first database. */
    DbName: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixed("DbName"),
    },
    /** It can only change together with `AdminUserPassword`. */
    AdminUsername: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /**
     * The password of the administrator, as a credential of another resource,
     * such as `password.credentials.value`. A plain text is refused, because it
     * would be recorded in the state. A read never returns the password, so
     * deploy can't see one that was changed outside it.
     */
    AdminUserPassword: {
      propertyType: "param",
      presence: "optional",
      sensitive: true,
      value: v.string(),
    },
    /** Whether Redshift makes the password, and keeps it in Secrets Manager. */
    ManageAdminPassword: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
    /** The KMS key of that secret. */
    AdminPasswordSecretKmsKeyId: {
      propertyType: "param",
      presence: "optional",
      value: kmsKey,
    },
    /**
     * The KMS key that encrypts the data. AWS encrypts the data again after a
     * change, which takes about 15 minutes for 8 TB and blocks other operations.
     */
    KmsKeyId: {
      propertyType: "param",
      presence: "optional",
      value: kmsKey,
    },
    /** The role that `COPY` and similar commands use by default. */
    DefaultIamRoleArn: {
      propertyType: "param",
      presence: "optional",
      value: arn("iam"),
    },
    /** All the roles of the namespace, with the default one. */
    IamRoles: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.array(arn("iam")), v.minLength(1)),
    },
    /** The logs to send to CloudWatch. */
    LogExports: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.array(v.picklist(values.logExports)), v.maxLength(16)),
    },
    /** What users of IAM Identity Center can do through IAM federation. */
    IdentityConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: v.strictObject({
        identityFederation: v.optional(
          v.strictObject({
            mode: v.optional(
              v.picklist(
                values["identityConfiguration.identityFederation.mode"],
              ),
            ),
            inherited: v.optional(v.boolean()),
          }),
        ),
        systemRolesFederation: v.optional(
          v.strictObject({
            roles: v.optional(v.pipe(v.array(v.string()), v.maxLength(20))),
            inherited: v.optional(v.boolean()),
          }),
        ),
      }),
    },
    /** The Redshift application of IAM Identity Center. */
    RedshiftIdcApplicationArn: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: arn("redshift"),
      rejectReplace: fixed("RedshiftIdcApplicationArn"),
    },
    /**
     * The name of the snapshot that Redshift takes before it deletes the
     * namespace. Set this or `SkipFinalSnapshot`. No snapshot may have the name
     * yet.
     */
    FinalSnapshotName: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** Days that Redshift keeps the final snapshot. */
    FinalSnapshotRetentionPeriod: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3653)),
    },
    /** Set to `true` to lose the data when the namespace is deleted. */
    SkipFinalSnapshot: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: v.record(v.string(), v.string()),
    },
    NamespaceArn: {
      propertyType: "computed",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    NamespaceId: {
      propertyType: "computed",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
    /** The ARN of the secret, when Redshift keeps the password. */
    AdminPasswordSecretArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

/**
 * Untested. Replacement is disabled. The databases, the users and the encryption
 * of Redshift Serverless. A workgroup gives it compute and an address.
 *
 * Create fails when a namespace has the name, and deploy doesn't take it over. A
 * delete takes the final snapshot that the config names. Redshift refuses it
 * while the namespace has a workgroup.
 *
 * Follows the blueprint `aws/redshift-serverless/namespace` at version 1.0.1.
 */
export const RedshiftServerlessNamespace =
  redshiftServerlessNamespaceSchema.defineOperations({
    create: async (params) => {
      const name = params.NamespaceName;
      if (await findNamespace(name)) throw nameTaken(subjectOf(name));
      try {
        await redshiftServerlessClient().createNamespace({
          namespaceName: name,
          adminUsername: params.AdminUsername,
          adminUserPassword: params.AdminUserPassword,
          manageAdminPassword: params.ManageAdminPassword,
          adminPasswordSecretKmsKeyId: params.AdminPasswordSecretKmsKeyId,
          dbName: params.DbName,
          kmsKeyId: params.KmsKeyId,
          defaultIamRoleArn: params.DefaultIamRoleArn,
          iamRoles: params.IamRoles,
          logExports: params.LogExports,
          identityConfiguration: params.IdentityConfiguration,
          redshiftIdcApplicationArn: params.RedshiftIdcApplicationArn,
          tags: tagList(params.Tags, "key", "value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error, { known: matchError(error) });
      }
    },

    // The settings that can't change are left out, because a difference in them
    // would ask for another namespace.
    read: async ({ NamespaceName }, context, params) => {
      const live = await requireNamespace(NamespaceName);
      settled(subjectOf(NamespaceName), live.status, context);
      return {
        NamespaceName,
        ...readParams(live, params),
        Tags: await readTags(live.namespaceArn),
        NamespaceArn: live.namespaceArn,
        NamespaceId: live.namespaceId,
        AdminPasswordSecretArn: live.adminPasswordSecretArn || undefined,
      } as RedshiftServerlessNamespaceReadResult;
    },

    update: async ({ NamespaceName }, patch, params, state, context) =>
      keepContext(context, async () => {
        const subject = subjectOf(NamespaceName);
        const live = await requireNamespace(NamespaceName);
        assertOurs(subject, live.namespaceId, state.NamespaceId);
        settled(subject, live.status, context);
        const wanted = { ...params, ...withoutUndefined(patch) };
        const read = readParams(live, wanted);
        await sendInTurn(
          subject,
          updateRequests(NamespaceName, patch, wanted, live),
          wanted,
          read,
          context,
        );
        if ("Tags" in patch) {
          await writeTags(live.namespaceArn, wanted.Tags ?? {});
        }
      }),

    delete: async ({ NamespaceName }, state, context) =>
      keepContext(context, async () => {
        const subject = subjectOf(NamespaceName);
        const live = await findNamespace(NamespaceName);
        if (!live) return;
        if (live.status === "DELETING") {
          throw waiting(`Redshift to delete the ${subject}`, context);
        }
        if (context?.deleting) {
          return assertApplied(subject, ["its deletion"], context);
        }
        assertOurs(
          subject,
          live.namespaceId,
          state.NamespaceId,
          ResourceDeletionRefusedError,
        );
        settled(subject, live.status, context);
        const finalSnapshotName = state.FinalSnapshotName;
        if (finalSnapshotName) {
          await assertNoSnapshot(subject, finalSnapshotName);
        } else if (state.SkipFinalSnapshot !== true) {
          throw new ResourceDeletionRefusedError(
            `Notation doesn't know whether the data of the ${subject} may be lost. Set FinalSnapshotName or SkipFinalSnapshot and deploy, and then delete it.`,
          );
        }
        await sendDelete(
          subject,
          context,
          () =>
            redshiftServerlessClient().deleteNamespace({
              namespaceName: NamespaceName,
              ...(finalSnapshotName && {
                finalSnapshotName,
                finalSnapshotRetentionPeriod:
                  state.FinalSnapshotRetentionPeriod,
              }),
            }),
          "A namespace with a workgroup can't be deleted, so delete its workgroup first.",
        );
      }),

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      return (
        rejectPasswordChange(previous, desired) ??
        rejectRemoval(previous, desired, RESETS, {
          LogExports: "Set it to an empty list to export none.",
          KmsKeyId:
            "To go back to the key of AWS, declare another namespace and move the data to it.",
        })
      );
    },

    deriveParams: ({ config }) => {
      const managed = config.ManageAdminPassword === true;
      const hasPassword = isSet(config, "AdminUserPassword");
      assertCredential(config);
      if (managed && hasPassword) {
        throw new Error(
          "Set either ManageAdminPassword to true or AdminUserPassword for the namespace.",
        );
      }
      if (hasPassword && !isSet(config, "AdminUsername")) {
        throw new Error("AdminUserPassword needs AdminUsername.");
      }
      if (!managed && isSet(config, "AdminPasswordSecretKmsKeyId")) {
        throw new Error(
          "AdminPasswordSecretKmsKeyId needs ManageAdminPassword.",
        );
      }
      if (isSet(config, "DefaultIamRoleArn") !== isSet(config, "IamRoles")) {
        throw new Error(
          "Set DefaultIamRoleArn and IamRoles together, because Redshift only changes both at once.",
        );
      }
      const skips = config.SkipFinalSnapshot === true;
      if (skips === isSet(config, "FinalSnapshotName")) {
        throw new Error(
          "Set either FinalSnapshotName to the name of the snapshot to take before the namespace is deleted, or SkipFinalSnapshot to true to lose its data.",
        );
      }
      if (skips && isSet(config, "FinalSnapshotRetentionPeriod")) {
        throw new Error(
          "FinalSnapshotRetentionPeriod needs FinalSnapshotName.",
        );
      }
      return {};
    },
  });

export type RedshiftServerlessNamespaceInstance = InstanceType<
  typeof RedshiftServerlessNamespace
>;

const subjectOf = (name: string) => `namespace ${name}`;

/**
 * Throws if the config gives the password as plain text, which would be recorded
 * in the state. Only a credential has a getter at deploy.
 */
function assertCredential(config: object): void {
  const password = Object.getOwnPropertyDescriptor(config, "AdminUserPassword");
  if (password?.value === undefined) return;
  throw new Error(
    "AdminUserPassword of the namespace must be a credential, such as `password.credentials.value`. Any other value would be recorded in the state as plain text. Or set ManageAdminPassword to true, so that Redshift makes the password.",
  );
}

const NO_RENAME =
  "Redshift can only change AdminUsername together with a new AdminUserPassword.";

/** Refuses a change of the administrator that Redshift has no request for. */
function rejectPasswordChange(
  previous: RedshiftServerlessNamespaceUpdateParams,
  desired: RedshiftServerlessNamespaceUpdateParams,
): string | undefined {
  const managed = desired.ManageAdminPassword === true;
  const hasPassword = desired.AdminUserPassword !== undefined;
  if (isUnknownAfterApply(desired.ManageAdminPassword)) return undefined;
  if (previous.ManageAdminPassword === true && !managed && !hasPassword) {
    return "Redshift needs an AdminUserPassword before it stops keeping the password in Secrets Manager.";
  }
  if (previous.AdminUserPassword !== undefined && !managed && !hasPassword) {
    return "The namespace would keep its password. Keep AdminUserPassword, or set ManageAdminPassword to true.";
  }
  if (
    managed &&
    previous.AdminUsername !== undefined &&
    desired.AdminUsername !== undefined &&
    !isUnknownAfterApply(desired.AdminUsername) &&
    previous.AdminUsername !== desired.AdminUsername
  ) {
    return `${NO_RENAME} Keep the name while ManageAdminPassword is true.`;
  }
  if (
    managed &&
    previous.ManageAdminPassword === true &&
    previous.AdminPasswordSecretKmsKeyId !== undefined &&
    desired.AdminPasswordSecretKmsKeyId === undefined
  ) {
    return "Redshift would keep the value of AdminPasswordSecretKmsKeyId, because AWS doesn't say how to return it to its default. Set it to another key instead.";
  }
  return undefined;
}

async function findNamespace(
  namespaceName: string,
): Promise<LiveNamespace | undefined> {
  const redshift = redshiftServerlessClient();
  try {
    return (await redshift.getNamespace({ namespaceName })).namespace;
  } catch (error) {
    const known = matchError(error, redshift.getNamespace);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function requireNamespace(name: string): Promise<LiveNamespace> {
  const namespace = await findNamespace(name);
  if (!namespace) {
    throw new ResourceNotFoundError(`The ${subjectOf(name)} was not found`);
  }
  return namespace;
}

/**
 * Throws if a snapshot has the name. AWS doesn't say whether a delete then fails
 * or loses the data without a new snapshot.
 */
async function assertNoSnapshot(
  subject: string,
  snapshotName: string,
): Promise<void> {
  const redshift = redshiftServerlessClient();
  try {
    await redshift.getSnapshot({ snapshotName });
  } catch (error) {
    const known = matchError(error, redshift.getSnapshot);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
  throw new ResourceDeletionRefusedError(
    `A snapshot named ${snapshotName} already exists, so Notation deleted nothing. Set FinalSnapshotName to a new name and deploy, and then delete the ${subject}.`,
  );
}

const keyId = (key: unknown) =>
  typeof key === "string" ? key.replace(/^arn:.*:key\//, "") : key;

/** Returns `wanted` if it is another form of the live key. */
const readKey = (live: string | undefined, wanted: string | undefined) =>
  wanted !== undefined && keyId(live) === keyId(wanted) ? wanted : live;

/**
 * Returns the ARNs of the roles. Redshift can return a role as text, such as
 * `IamRole(applyStatus=in-sync, iamRoleArn=arn:aws:iam::123456789012:role/a)`.
 */
const readRoles = (roles: string[] = []) =>
  roles
    .filter((role) => !/^IamRole\(.*applyStatus=removing/.test(role))
    .map(
      (role) =>
        /^IamRole\(.*?iamRoleArn=(.*?)(?:, \w+=.*)?\)$/.exec(role)?.[1] ?? role,
    );

/** Returns the live settings that config sets, in the form of config. */
function readParams(
  live: LiveNamespace,
  config: RedshiftServerlessNamespaceUpdateParams | undefined,
) {
  return observedSettings<RedshiftServerlessNamespaceUpdateParams>(
    OBSERVED,
    {
      AdminUsername: live.adminUsername,
      ManageAdminPassword: Boolean(live.adminPasswordSecretArn),
      AdminPasswordSecretKmsKeyId: readKey(
        live.adminPasswordSecretKmsKeyId,
        config?.AdminPasswordSecretKmsKeyId,
      ),
      KmsKeyId: readKey(live.kmsKeyId, config?.KmsKeyId),
      DefaultIamRoleArn: live.defaultIamRoleArn,
      IamRoles: readRoles(live.iamRoles),
      LogExports: live.logExports ?? [],
      IdentityConfiguration: live.identityConfiguration,
    },
    config,
  );
}

/** Returns a request for each group of settings that AWS changes as one. */
function updateRequests(
  namespaceName: string,
  patch: RedshiftServerlessNamespaceUpdateParams,
  wanted: RedshiftServerlessNamespaceUpdateParams,
  live: LiveNamespace,
): Change[] {
  const request = (
    params: string[],
    input: Omit<UpdateNamespaceInput, "namespaceName">,
  ): Change => ({
    params,
    send: () =>
      redshiftServerlessClient().updateNamespace({ namespaceName, ...input }),
  });
  const read = readParams(live, wanted);
  const requests: Change[] = [];
  const admin = adminRequest(patch, wanted, live);
  if (admin) requests.push(request(admin.params, admin.input));
  const differs = (names: (keyof typeof patch)[]) =>
    names.some(
      (name) =>
        patch[name] !== undefined && !sameValue(read[name], wanted[name]),
    );
  if (differs(["DefaultIamRoleArn", "IamRoles"])) {
    requests.push(
      request(["DefaultIamRoleArn", "IamRoles"], {
        defaultIamRoleArn: wanted.DefaultIamRoleArn,
        iamRoles: wanted.IamRoles,
      }),
    );
  }
  if (differs(["LogExports"])) {
    requests.push(request(["LogExports"], { logExports: wanted.LogExports }));
  }
  if (differs(["IdentityConfiguration"])) {
    requests.push(
      request(["IdentityConfiguration"], {
        identityConfiguration: wanted.IdentityConfiguration,
      }),
    );
  }
  // It blocks the other changes for the longest time, so it comes last.
  if (differs(["KmsKeyId"])) {
    requests.push(request(["KmsKeyId"], { kmsKeyId: wanted.KmsKeyId }));
  }
  return requests;
}

/**
 * Returns the request that changes the administrator, or undefined when it is as
 * wanted. Throws before any change if Redshift has no request for it.
 */
function adminRequest(
  patch: RedshiftServerlessNamespaceUpdateParams,
  wanted: RedshiftServerlessNamespaceUpdateParams,
  live: LiveNamespace,
): { params: string[]; input: Partial<UpdateNamespaceInput> } | undefined {
  const password = patch.AdminUserPassword;
  const isManaged = Boolean(live.adminPasswordSecretArn);
  const renames =
    wanted.AdminUsername !== undefined &&
    wanted.AdminUsername !== live.adminUsername;
  if (wanted.ManageAdminPassword !== true && password !== undefined) {
    return {
      params: ["AdminUserPassword", "AdminUsername", "ManageAdminPassword"],
      input: {
        adminUsername: wanted.AdminUsername,
        adminUserPassword: password,
        ...(isManaged && { manageAdminPassword: false }),
      },
    };
  }
  if (renames) {
    throw new Error(
      `${NO_RENAME} Nothing was changed. The live name is ${live.adminUsername}. Use this name, or give the credential a new value too.`,
    );
  }
  if (wanted.ManageAdminPassword !== true) {
    if (!isManaged || !("ManageAdminPassword" in patch)) return undefined;
    throw new Error(
      "Redshift needs a new AdminUserPassword before it stops keeping the password in Secrets Manager. Nothing was changed. Give the credential a new value.",
    );
  }
  const { AdminPasswordSecretKmsKeyId } = wanted;
  const sameKey = sameValue(
    readParams(live, wanted).AdminPasswordSecretKmsKeyId,
    AdminPasswordSecretKmsKeyId,
  );
  if (isManaged && sameKey) return undefined;
  return {
    params: ["ManageAdminPassword", "AdminPasswordSecretKmsKeyId"],
    input: {
      manageAdminPassword: true,
      adminPasswordSecretKmsKeyId: AdminPasswordSecretKmsKeyId,
    },
  };
}
