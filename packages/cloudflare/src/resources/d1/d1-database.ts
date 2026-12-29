import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  values,
  type DatabaseJurisdiction,
  type DatabasePrimaryLocationHint,
  type DatabaseReadReplicationMode,
} from "@notation/blueprints-cloudflare/d1/database";
import { accountId } from "src/api/client";
import { d1 } from "src/api/d1";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { findCreated } from "src/resources/find-created";
import { refuseReplace } from "src/resources/refuse-replace";

type D1DatabaseKey = { AccountId: string; DatabaseId: string };

type D1DatabaseUpdateParams = {
  PrimaryLocationHint?: DatabasePrimaryLocationHint;
  ReadReplicationMode?: DatabaseReadReplicationMode;
};

type D1DatabaseCreateParams = D1DatabaseUpdateParams & {
  AccountId: string;
  DatabaseName: string;
  Jurisdiction?: DatabaseJurisdiction;
};

export type D1DatabaseSchema = {
  Key: D1DatabaseKey;
  CreateParams: D1DatabaseCreateParams;
  UpdateParams: D1DatabaseUpdateParams;
  ReadResult: {};
};

const d1Database = resource<D1DatabaseSchema>({
  type: "cloudflare/d1/D1Database",
  provider: "@notation/cloudflare/resources",
  deletes: "tables and data",
});

const d1DatabaseSchema = d1Database.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this D1 database was created in the account ${previous}. A database can't move to another account, and replacing it would delete its data. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  DatabaseId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The database's name: 1 to 255 letters, digits, hyphens and underscores,
   * starting with a letter or digit. It must be unique in the account, in any
   * jurisdiction. Names that differ only by case are different names.
   */
  DatabaseName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: (previous, desired) =>
      `The database name is ${desired}, but this D1 database was created as ${previous}. Cloudflare can't rename a database, and replacing it would delete its data. Set the name back to ${previous} to keep the database. To start with an empty database, remove the database from your code and deploy, then add it back with the new name and deploy again.`,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,254}$/,
        "A D1 database name must be 1 to 255 letters, digits, hyphens and underscores, and must start with a letter or digit.",
      ),
    ),
  },
  /** Keeps the database's data in the jurisdiction. */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    rejectReplace: (previous, desired) =>
      `The jurisdiction of this D1 database is ${previous ?? "not set"}, and the code sets it to ${desired ?? "nothing"}. Cloudflare sets the jurisdiction only when it creates a database, so the change would replace the database and delete its data. To make this change, remove the database from your code and deploy, then add it back and deploy again.`,
    value: v.picklist(values.jurisdiction),
  },
  /**
   * Where Cloudflare should place the primary when it creates the database.
   * A jurisdiction takes precedence over the hint. Cloudflare doesn't return
   * the hint, and a change to it doesn't move a database that exists.
   */
  PrimaryLocationHint: {
    propertyType: "param",
    presence: "optional",
    hidden: true,
    value: v.picklist(values.primary_location_hint),
  },
  /** `auto` lets Cloudflare place read replicas of the database. */
  ReadReplicationMode: {
    propertyType: "param",
    presence: "optional",
    default: "disabled",
    value: v.picklist(values["read_replication.mode"]),
  },
} as const);

const keyRequest = (key: D1DatabaseKey) => ({
  account_id: key.AccountId,
  database_id: key.DatabaseId,
});

/** Returns `undefined` if the account has no database with the name. */
async function findByName(account: string, name: string) {
  try {
    const database = await d1.getDatabase({
      account_id: account,
      database_id: name,
    });
    // The path takes an ID or a name, and an ID wins. A name that looks like
    // the ID of another database therefore returns that database.
    return database.name === name ? database : undefined;
  } catch (error) {
    const known = matchError(error, d1.getDatabase);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const nameTakenMessage = (account: string, name: string) =>
  `The Cloudflare account ${account} already has a D1 database named ${name}. Give this database another name, or delete the other database if you no longer need it. If a previous deploy failed partway, the database may be the one it made, so check it before you delete it.`;

/**
 * A Cloudflare D1 database. Create fails when the account has a database with
 * the name, in any jurisdiction. Deploy doesn't take over an existing
 * database, because a later destroy would then delete it and its data. Delete
 * deletes the database and its data, also while a Worker is bound to it.
 *
 * Follows the blueprint `cloudflare/d1/database` at version 1.0.0.
 */
export const D1Database = d1DatabaseSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever `find` returns, even
  // a database that it didn't create. Instead, `create` looks for the name
  // itself when the outcome of its call is unknown. No database had the name
  // just before the call, so it treats one that it finds afterwards as its own.
  // This is wrong only if something else created the name in between.
  create: async (params) => {
    const { AccountId, DatabaseName } = params;
    if (await findByName(AccountId, DatabaseName)) {
      throw new Error(nameTakenMessage(AccountId, DatabaseName));
    }
    try {
      const database = await d1.createDatabase({
        account_id: AccountId,
        name: DatabaseName,
        jurisdiction: params.Jurisdiction,
        primary_location_hint: params.PrimaryLocationHint,
        read_replication: params.ReadReplicationMode && {
          mode: params.ReadReplicationMode,
        },
      });
      return { DatabaseId: database.uuid! };
    } catch (error) {
      // A plain error, so that deploy doesn't take the database over. The
      // database may belong to something that notation doesn't manage.
      const known = matchError(error, d1.createDatabase);
      if (known?.kind === "already exists") {
        throw new Error(nameTakenMessage(AccountId, DatabaseName), {
          cause: error,
        });
      }
      const mapped = mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findCreated(() =>
        findByName(AccountId, DatabaseName),
      );
      if (!created) throw mapped;
      return { DatabaseId: created.uuid! };
    }
  },

  read: async (key) => {
    try {
      const { read_replication } = await d1.getDatabase(keyRequest(key));
      // The read leaves out the name and the jurisdiction. They are immutable,
      // and drift in an immutable field plans a replace without calling
      // `rejectReplace`. The name can drift, because Cloudflare can restore a
      // deleted database with its ID and a new name, and a replace would then
      // delete the restored data.
      return {
        AccountId: key.AccountId,
        DatabaseId: key.DatabaseId,
        ReadReplicationMode: read_replication?.mode,
      };
    } catch (error) {
      const known = matchError(error, d1.getDatabase);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("D1 database was not found");
  },

  // ReadReplicationMode is the only param that an update can change. Deploy
  // doesn't compare the location hint, which is hidden.
  update: async (key, _patch, params) => {
    try {
      await d1.updateDatabase({
        ...keyRequest(key),
        read_replication: { mode: params.ReadReplicationMode ?? "disabled" },
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    try {
      await d1.deleteDatabase(keyRequest(key));
    } catch (error) {
      const known = matchError(error, d1.deleteDatabase);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: refuseReplace(
    "Replacing this D1 database would delete it and its data.",
  ),

  deriveParams: () => ({ AccountId: accountId() }),
});

export type D1DatabaseInstance = InstanceType<typeof D1Database>;
