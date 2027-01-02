// Checking level: untested
import * as v from "valibot";
import { resource, sameValue } from "@notation/resource";
import type { PutDataLakeSettingsInput } from "@notation/blueprints-aws-lakeformation";
import { change, readOrMissing } from "src/resources/utils/calls";
import { observedSettings } from "src/resources/utils/settings";
import { lakeFormationClient } from "./client";
import { catalogId } from "./shared";

type Principal = { DataLakePrincipalIdentifier: string };

type DefaultPermission = { Principal: Principal; Permissions: "ALL"[] };

export type LakeFormationDataLakeSettingsKey = { CatalogId: string };

export type LakeFormationDataLakeSettingsUpdateParams = {
  DataLakeAdmins?: Principal[];
  ReadOnlyAdmins?: Principal[];
  CreateDatabaseDefaultPermissions?: DefaultPermission[];
  CreateTableDefaultPermissions?: DefaultPermission[];
  Parameters?: Record<string, string>;
  TrustedResourceOwners?: string[];
  AllowExternalDataFiltering?: boolean;
  AllowFullTableExternalDataAccess?: boolean;
  ExternalDataFilteringAllowList?: Principal[];
  AuthorizedSessionTagValueList?: string[];
  IdpSettings?: { Scope?: Principal[]; UseIAMRoleGrants?: boolean };
};

export type LakeFormationDataLakeSettingsSchema = {
  Key: LakeFormationDataLakeSettingsKey;
  CreateParams: LakeFormationDataLakeSettingsKey &
    LakeFormationDataLakeSettingsUpdateParams;
  UpdateParams: LakeFormationDataLakeSettingsUpdateParams;
  ReadResult: {};
};

const lakeFormationDataLakeSettings =
  resource<LakeFormationDataLakeSettingsSchema>({
    type: "aws/lakeformation/LakeFormationDataLakeSettings",
    provider: "@notation/aws/resources/lakeformation",
    // Delete changes nothing.
    deletes: false,
    untested: true,
    // After an interrupted create, the next deploy makes the create again. It
    // must not take the settings of someone else for those of the last deploy.
    requireCreateResult: true,
  });

const principal = v.strictObject({
  DataLakePrincipalIdentifier: v.pipe(
    v.string(),
    v.minLength(1),
    v.maxLength(255),
  ),
});

const principals = (min: number, max: number) =>
  v.pipe(
    v.array(principal),
    v.minLength(min),
    v.maxLength(max),
    v.check(
      (list) => new Set(list.map(idOf)).size === list.length,
      "Expected each principal once",
    ),
  );

const defaultPermissions = v.pipe(
  v.array(
    v.strictObject({
      Principal: v.strictObject({
        DataLakePrincipalIdentifier: v.literal("IAM_ALLOWED_PRINCIPALS"),
      }),
      Permissions: v.pipe(v.array(v.literal("ALL")), v.length(1)),
    }),
  ),
  v.maxLength(1),
);

const shortTexts = v.array(
  v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
);

const optional = <const Value>(value: Value) =>
  ({ propertyType: "param", presence: "optional", value }) as const;

const lakeFormationDataLakeSettingsSchema =
  lakeFormationDataLakeSettings.defineSchema({
    /** The Data Catalog, which is usually the ID of the account. */
    CatalogId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: catalogId,
    },
    /**
     * The IAM users and roles that control all of Lake Formation. Deploy
     * refuses to remove an administrator that your code never had.
     */
    DataLakeAdmins: optional(principals(1, 30)),
    /** The IAM users and roles that can see everything, but change nothing. */
    ReadOnlyAdmins: optional(principals(0, 30)),
    /**
     * Who gets access to a new database. Use `[]` for only the permissions of
     * Lake Formation, or give `ALL` to `IAM_ALLOWED_PRINCIPALS` for IAM.
     */
    CreateDatabaseDefaultPermissions: optional(defaultPermissions),
    /** The same as `CreateDatabaseDefaultPermissions`, for a new table. */
    CreateTableDefaultPermissions: optional(defaultPermissions),
    /** Such as `CROSS_ACCOUNT_VERSION`. Deploy keeps the other parameters. */
    Parameters: optional(v.record(v.string(), v.string())),
    /** The accounts that can see the ARNs of your users in their logs. */
    TrustedResourceOwners: optional(shortTexts),
    /** Whether Amazon EMR clusters can read the registered locations. */
    AllowExternalDataFiltering: optional(v.boolean()),
    /** Whether other query engines get credentials without session tags. */
    AllowFullTableExternalDataAccess: optional(v.boolean()),
    /** The accounts whose Amazon EMR clusters can filter data. */
    ExternalDataFilteringAllowList: optional(principals(0, 30)),
    /** The session tag values with which a query engine gets credentials. */
    AuthorizedSessionTagValueList: optional(shortTexts),
    /** Access of sessions with an identity from an identity provider. */
    IdpSettings: optional(
      v.strictObject({
        Scope: v.optional(principals(0, 100)),
        UseIAMRoleGrants: v.optional(v.boolean()),
      }),
    ),
  } as const);

/**
 * Untested. Replacement is disabled. The administrators and the settings of a
 * Data Catalog in Lake Formation. Every catalog has them, so create changes the
 * settings that are there. Deploy keeps each setting that the config leaves
 * out. Delete changes nothing, because it could lock everyone out.
 *
 * Follows the blueprint `aws/lakeformation/data-lake-settings` at version
 * 1.0.0.
 */
export const LakeFormationDataLakeSettings =
  lakeFormationDataLakeSettingsSchema.defineOperations({
    create: async (params) => {
      await write(params.CatalogId, params, {});
    },

    // State records what this returns, and an update removes only entries that
    // state has. So the read leaves out the entries that config doesn't have,
    // because someone else added them.
    read: async ({ CatalogId }, _context, params) => ({
      CatalogId,
      ...observedSettings(
        SETTINGS,
        withoutOthers(await liveSettings(CatalogId), params),
        params,
      ),
    }),

    update: async ({ CatalogId }, _patch, params, state) => {
      await write(CatalogId, params, state);
    },

    delete: async () => undefined,
  });

export type LakeFormationDataLakeSettingsInstance = InstanceType<
  typeof LakeFormationDataLakeSettings
>;

type Settings = LakeFormationDataLakeSettingsUpdateParams;

const SETTINGS = [
  "DataLakeAdmins",
  "ReadOnlyAdmins",
  "CreateDatabaseDefaultPermissions",
  "CreateTableDefaultPermissions",
  "Parameters",
  "TrustedResourceOwners",
  "AllowExternalDataFiltering",
  "AllowFullTableExternalDataAccess",
  "ExternalDataFilteringAllowList",
  "AuthorizedSessionTagValueList",
  "IdpSettings",
] as const;

type Entry = string | Principal;

/** The lists in which a missing entry takes access from someone. */
const guardedLists = (settings: Settings) => ({
  DataLakeAdmins: settings.DataLakeAdmins,
  ReadOnlyAdmins: settings.ReadOnlyAdmins,
  TrustedResourceOwners: settings.TrustedResourceOwners,
  ExternalDataFilteringAllowList: settings.ExternalDataFilteringAllowList,
  AuthorizedSessionTagValueList: settings.AuthorizedSessionTagValueList,
  "IdpSettings.Scope": settings.IdpSettings?.Scope,
});

function idOf(entry: Entry): string {
  return typeof entry === "string"
    ? entry
    : (entry.DataLakePrincipalIdentifier ?? "");
}

/** Returns the live settings without the guarded entries that config lacks. */
function withoutOthers(live: Settings, params: Settings = {}): Settings {
  const wanted = guardedLists(params);
  const own = <T extends Entry>(
    name: keyof typeof wanted,
    list: T[] | undefined,
  ) => {
    const ids = (wanted[name] ?? []).map(idOf);
    return list?.filter((entry) => ids.includes(idOf(entry)));
  };
  return {
    ...live,
    DataLakeAdmins: own("DataLakeAdmins", live.DataLakeAdmins),
    ReadOnlyAdmins: own("ReadOnlyAdmins", live.ReadOnlyAdmins),
    TrustedResourceOwners: own(
      "TrustedResourceOwners",
      live.TrustedResourceOwners,
    ),
    ExternalDataFilteringAllowList: own(
      "ExternalDataFilteringAllowList",
      live.ExternalDataFilteringAllowList,
    ),
    AuthorizedSessionTagValueList: own(
      "AuthorizedSessionTagValueList",
      live.AuthorizedSessionTagValueList,
    ),
    IdpSettings: live.IdpSettings && {
      ...live.IdpSettings,
      Scope: own("IdpSettings.Scope", live.IdpSettings.Scope),
    },
  };
}

async function liveSettings(CatalogId: string): Promise<Settings> {
  const { DataLakeSettings } = await readOrMissing(
    "LakeFormationDataLakeSettings",
    () => lakeFormationClient().getDataLakeSettings({ CatalogId }),
  );
  if (!DataLakeSettings) {
    // Without the live settings, a write would remove all that config lacks.
    throw new Error(
      `Lake Formation returned no settings for the catalog ${CatalogId}`,
    );
  }
  return DataLakeSettings as Settings;
}

/**
 * Writes the config over the live settings. A write replaces all settings, and
 * Lake Formation has no condition for it, so it sends back the ones that config
 * leaves out. `recorded` has the entries that were in the config of the last
 * deploy and that its read found.
 */
async function write(
  CatalogId: string,
  params: Settings,
  recorded: Settings,
): Promise<void> {
  const live = await liveSettings(CatalogId);
  const wanted = guardedLists(params);
  const before = guardedLists(recorded);
  const extra = Object.entries(guardedLists(live)).flatMap(([key, entries]) => {
    const name = key as keyof typeof wanted;
    if (!wanted[name]) return [];
    const expected = [...wanted[name], ...(before[name] ?? [])].map(idOf);
    const others = (entries ?? [])
      .map(idOf)
      .filter((id) => !expected.includes(id));
    return others.length > 0 ? [`${name} has ${others.join(", ")}`] : [];
  });
  if (extra.length > 0) {
    throw new Error(
      `Deploy doesn't remove access that it didn't give. In the settings of the catalog ${CatalogId}, ${extra.join("; ")}. Add each of them to your code, or remove it in Lake Formation, then deploy again.`,
    );
  }

  const next: Settings = { ...live };
  const observed = observedSettings<Settings>(SETTINGS, live, params);
  let changed = false;
  for (const name of SETTINGS) {
    if (params[name] === undefined || params[name] === null) continue;
    if (sameValue(params[name], observed[name])) continue;
    changed = true;
    Object.assign(next, { [name]: params[name] });
  }
  if (!changed) return;
  next.Parameters = merged(live.Parameters, params.Parameters);
  next.IdpSettings = merged(live.IdpSettings, params.IdpSettings);
  await change(() =>
    lakeFormationClient().putDataLakeSettings({
      CatalogId,
      DataLakeSettings: next as PutDataLakeSettingsInput["DataLakeSettings"],
    }),
  );
}

const merged = <T extends object>(live?: T, wanted?: T): T | undefined =>
  live || wanted ? ({ ...live, ...wanted } as T) : undefined;
