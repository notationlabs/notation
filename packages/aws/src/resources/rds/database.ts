import { isUnknownAfterApply, sameValue } from "@notation/resource";
import * as v from "valibot";
import * as shared from "src/resources/utils/database/database";
import {
  isSet,
  notApplied,
  type Together,
} from "src/resources/utils/database/database";

// What only RDSDBInstance and RDSDBCluster share.

export const deletionFields = {
  ...shared.deletionFields,
  /**
   * Whether the automated backups are deleted with the database. Without it,
   * RDS deletes them.
   */
  DeleteAutomatedBackups: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const;

export type DeletionParams = shared.DeletionParams & {
  DeleteAutomatedBackups?: boolean;
};

/** What a delete of a database with these params loses. */
export const lostData = (params: DeletionParams): string =>
  shared.lostData(params, params.DeleteAutomatedBackups !== false);

/** Checks a change that the params of a database don't show by themselves. */
export function rejectDatabaseChange(
  kind: string,
  previous: object,
  desired: object | undefined,
  resets: readonly string[],
  hints?: Record<string, string>,
): string | undefined {
  const rejected = shared.rejectDatabaseChange(
    kind,
    previous,
    desired,
    resets,
    hints,
  );
  if (rejected || !desired) return rejected;
  const before = previous as PasswordParams;
  const after = desired as PasswordParams;
  if (
    before.ManageMasterUserPassword === true &&
    after.ManageMasterUserPassword === true &&
    !isUnknownAfterApply(after.MasterUserSecretKmsKeyId) &&
    !sameValue(before.MasterUserSecretKmsKeyId, after.MasterUserSecretKmsKeyId)
  ) {
    return `RDS can't change MasterUserSecretKmsKeyId while it keeps the password of the ${kind}.`;
  }
  return undefined;
}

export const applyFields = {
  /**
   * Whether a change starts at once. It then also starts every change that
   * waits for the maintenance window. With `false`, a change that needs the
   * window waits for it, and deploy doesn't wait for the change. Deploy refuses
   * such a change if RDS can't show that it waits.
   */
  ApplyImmediately: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /** Must be `true` while `EngineVersion` changes to another major version. */
  AllowMajorVersionUpgrade: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const;

export type ApplyParams = {
  ApplyImmediately?: boolean;
  AllowMajorVersionUpgrade?: boolean;
};

export const passwordFields = {
  /**
   * The password of the master user, as a credential of another resource, such
   * as `password.credentials.value`. A plain text is refused, because it would
   * be recorded in the state. A read never returns the password, so deploy
   * can't see one that was changed outside it.
   */
  MasterUserPassword: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.string(),
  },
  /** Whether RDS makes the password, and keeps it in Secrets Manager. */
  ManageMasterUserPassword: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The KMS key of that secret. It can't change while RDS keeps the secret. */
  MasterUserSecretKmsKeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
} as const;

export type PasswordParams = {
  MasterUserPassword?: string;
  ManageMasterUserPassword?: boolean;
  MasterUserSecretKmsKeyId?: string;
};

export function assertPassword(kind: string, config: object): void {
  const literal = Object.getOwnPropertyDescriptor(
    config,
    "MasterUserPassword",
  )?.value;
  if (literal !== undefined) {
    throw new Error(
      `MasterUserPassword of the ${kind} must be a credential, such as \`password.credentials.value\`. Any other value would be recorded in the state as plain text. Or set ManageMasterUserPassword to true, so that RDS makes the password.`,
    );
  }
  const managed = (config as PasswordParams).ManageMasterUserPassword === true;
  if (managed === isSet(config, "MasterUserPassword")) {
    throw new Error(
      `Set either ManageMasterUserPassword to true or MasterUserPassword for the ${kind}.`,
    );
  }
  if (!managed && isSet(config, "MasterUserSecretKmsKeyId")) {
    throw new Error("MasterUserSecretKmsKeyId needs ManageMasterUserPassword.");
  }
}

/** The params of a database that config can stop setting. */
export const RESETS = [
  "FinalDBSnapshotIdentifier",
  "SkipFinalSnapshot",
  "DeleteAutomatedBackups",
  "ApplyImmediately",
  "AllowMajorVersionUpgrade",
  "MasterUserPassword",
  "ManageMasterUserPassword",
  "MasterUserSecretKmsKeyId",
  "Tags",
] as const;

/**
 * Returns the fields of a request that change the master password, or that
 * make RDS keep it. `password` is undefined when the credential didn't change.
 */
export function passwordRequest(
  patch: object,
  params: PasswordParams,
  hasSecret: boolean,
): PasswordParams {
  if (params.ManageMasterUserPassword === true) {
    if (hasSecret) return {};
    return {
      ManageMasterUserPassword: true,
      MasterUserSecretKmsKeyId: params.MasterUserSecretKmsKeyId,
    };
  }
  const password = (patch as PasswordParams).MasterUserPassword;
  if (password === undefined) {
    if (hasSecret && "ManageMasterUserPassword" in patch) {
      throw new Error(
        "RDS needs a new MasterUserPassword before it stops keeping the password in Secrets Manager. Give the credential a new value.",
      );
    }
    return {};
  }
  return {
    MasterUserPassword: password,
    ...(hasSecret ? { ManageMasterUserPassword: false } : {}),
  };
}

/**
 * A move to another VPC without these sets the defaults of that VPC. A change
 * of only these doesn't name the subnet group, because RDS can take that for a
 * move.
 */
export const MOVE: Together = {
  changes: ["DBSubnetGroupName"],
  sends: ["VpcSecurityGroupIds", "NetworkType"],
};

/**
 * Refuses a change that may wait for the maintenance window and that RDS
 * doesn't list with the changes that wait. Deploy couldn't tell such a change
 * from one that RDS gave up. `names` are the params that this applies to.
 */
export function assertShowsWait(
  kind: string,
  names: readonly string[],
  request: object,
  wanted: ApplyParams,
  read: object,
): void {
  if (wanted.ApplyImmediately !== false) return;
  const sent = names.filter((name) => Object.hasOwn(request, name));
  const hidden = notApplied(sent, wanted, read);
  if (hidden.length === 0) return;
  throw new Error(
    `RDS doesn't show whether a change of ${hidden.join(", ")} waits for the maintenance window, so deploy can't make it while ApplyImmediately is false. Nothing was changed. Set ApplyImmediately to true to change the ${kind} now, which also starts every change that waits.`,
  );
}
