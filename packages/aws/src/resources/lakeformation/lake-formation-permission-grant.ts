// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GrantPermissionsInput,
  ListPermissionsOutput,
} from "@notation/blueprints-aws-lakeformation";
import { change, orMissing, remove } from "src/resources/utils/calls";
import { callsByCode } from "src/resources/utils/calls-by-code";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { exactlyOne } from "src/resources/utils/exactly-one";
import { lakeFormationClient } from "./client";
import {
  catalogId,
  columnNames,
  entityName,
  glueName,
  inGroups,
  tagKey,
  tagValue,
  targetText,
  withCatalog,
  withColumns,
  type Target,
} from "./shared";

const values = (
  await optionalPackage(
    "lakeformation",
    () => import("@notation/blueprints-aws-lakeformation/permission-grant"),
  )
).values;

type Permission = (typeof values)["Permissions"][number];

export type LakeFormationPermissionGrantKey = {
  CatalogId: string;
  Principal: { DataLakePrincipalIdentifier: string };
  Resource: Target;
  Condition?: { Expression: string };
};

export type LakeFormationPermissionGrantUpdateParams = {
  Permissions: Permission[];
  PermissionsWithGrantOption?: Permission[];
};

export type LakeFormationPermissionGrantSchema = {
  Key: LakeFormationPermissionGrantKey;
  CreateParams: LakeFormationPermissionGrantKey &
    LakeFormationPermissionGrantUpdateParams;
  UpdateParams: LakeFormationPermissionGrantUpdateParams;
  ReadResult: {};
};

const lakeFormationPermissionGrant =
  resource<LakeFormationPermissionGrantSchema>({
    type: "aws/lakeformation/LakeFormationPermissionGrant",
    provider: "@notation/aws/resources/lakeformation",
    deletes: false,
    untested: true,
    // A grant adds to the permissions of the principal, whoever gave them.
    requireCreateResult: true,
    // The blueprint doesn't say how soon a list has a new grant.
    readLagsCreate: true,
  });

const inCatalog = { CatalogId: v.optional(catalogId) };
const wildcard = v.optional(v.strictObject({}));
const tagValues = v.pipe(
  v.array(tagValue),
  v.minLength(1),
  v.maxLength(50),
  v.check(
    (list) => new Set(list).size === list.length,
    "Expected each value once",
  ),
);

const targets = {
  Catalog: v.strictObject({ Id: v.optional(catalogId) }),
  Database: v.strictObject({ ...inCatalog, Name: glueName }),
  Table: v.pipe(
    v.strictObject({
      ...inCatalog,
      DatabaseName: glueName,
      Name: v.optional(glueName),
      TableWildcard: wildcard,
    }),
    exactlyOne("Name", "TableWildcard"),
  ),
  TableWithColumns: v.pipe(
    v.strictObject({
      ...inCatalog,
      DatabaseName: glueName,
      Name: glueName,
      ColumnNames: v.optional(columnNames),
      ColumnWildcard: v.optional(
        v.strictObject({ ExcludedColumnNames: v.optional(columnNames) }),
      ),
    }),
    exactlyOne("ColumnNames", "ColumnWildcard"),
  ),
  DataLocation: v.strictObject({ ...inCatalog, ResourceArn: v.string() }),
  DataCellsFilter: v.strictObject({
    TableCatalogId: v.optional(catalogId),
    DatabaseName: glueName,
    TableName: glueName,
    Name: entityName,
  }),
  LFTag: v.strictObject({
    ...inCatalog,
    TagKey: tagKey,
    TagValues: tagValues,
  }),
  LFTagPolicy: v.pipe(
    v.strictObject({
      ...inCatalog,
      ResourceType: v.picklist(values["Resource.LFTagPolicy.ResourceType"]),
      Expression: v.optional(
        v.pipe(
          v.array(v.strictObject({ TagKey: tagKey, TagValues: tagValues })),
          v.minLength(1),
        ),
      ),
      ExpressionName: v.optional(entityName),
    }),
    exactlyOne("Expression", "ExpressionName"),
  ),
  LFTagExpression: v.strictObject({ ...inCatalog, Name: entityName }),
  RLSPolicy: v.strictObject({ ...inCatalog, Name: entityName }),
  UserDefinedFunction: v.pipe(
    v.strictObject({
      ...inCatalog,
      DatabaseName: glueName,
      Name: v.optional(entityName),
      UserDefinedFunctionWildcard: wildcard,
    }),
    exactlyOne("Name", "UserDefinedFunctionWildcard"),
  ),
  /** The principal must be a function that Lake Formation governs. */
  AnyResource: v.strictObject({
    ...inCatalog,
    ResourceType: v.picklist(values["Resource.AnyResource.ResourceType"]),
  }),
};

const permissions = v.pipe(
  v.array(v.picklist(values.Permissions)),
  v.check(
    (list) => new Set(list).size === list.length,
    "Expected each permission once",
  ),
);

const lakeFormationPermissionGrantSchema =
  lakeFormationPermissionGrant.defineSchema({
    /** The Data Catalog of the grant, which is usually your account ID. */
    CatalogId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: catalogId,
    },
    /** Such as the ARN of an IAM role, or the ID of another account. */
    Principal: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.strictObject({
        DataLakePrincipalIdentifier: v.pipe(
          v.string(),
          v.minLength(1),
          v.maxLength(255),
        ),
      }),
    },
    /** One resource, such as `{ Database: { Name: "sales" } }`. */
    Resource: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(
        v.strictObject(v.partial(v.object(targets)).entries),
        exactlyOne(...(Object.keys(targets) as (keyof typeof targets)[])),
      ) as v.GenericSchema<Target>,
    },
    /** A Cedar expression about the attributes of the principal. */
    Condition: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      secondaryKey: true,
      value: v.strictObject({
        Expression: v.pipe(v.string(), v.minLength(1), v.maxLength(3000)),
      }),
    },
    /**
     * What the principal can do. Deploy leaves the other permissions that the
     * principal has on the resource alone.
     */
    Permissions: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(permissions, v.minLength(1)),
    },
    /** The permissions of `Permissions` that the principal can pass on. */
    PermissionsWithGrantOption: {
      propertyType: "param",
      presence: "optional",
      value: permissions,
    },
  } as const);

/**
 * Untested. Replacement is disabled. The permissions of one principal on one
 * resource of Lake Formation. Create fails when the principal already has one
 * of the permissions, and deploy doesn't take it over. Delete revokes only the
 * permissions of this resource.
 *
 * Follows the blueprint `aws/lakeformation/permission-grant` at version 1.0.0.
 */
export const LakeFormationPermissionGrant =
  lakeFormationPermissionGrantSchema.defineOperations({
    create: async ({
      Permissions,
      PermissionsWithGrantOption = [],
      ...key
    }) => {
      checkOptions(Permissions, PermissionsWithGrantOption);
      // Without the resource, the call below fails with the error of AWS.
      const held = (await orMissing(liveGrants(key))) ?? [];
      const taken = Permissions.filter((name) =>
        held.some(({ granted }) => granted.has(name)),
      );
      if (taken.length > 0) {
        throw new Error(
          `${key.Principal.DataLakePrincipalIdentifier} already has the permissions ${taken.join(", ")} on ${targetText(key.Resource, key.CatalogId)}, and Notation can't confirm that this deployment granted them. Revoke them in Lake Formation and deploy again, or leave them out of Permissions.`,
        );
      }
      const lakeFormation = lakeFormationClient();
      try {
        await lakeFormation.grantPermissions(
          request(key, Permissions, PermissionsWithGrantOption),
        );
      } catch (error) {
        const known = matchError(error, lakeFormation.grantPermissions);
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      const held = await liveGrants(key);
      const all = (pick: (grant: Grant) => Set<Permission>) =>
        values.Permissions.filter((name) =>
          held.every((grant) => pick(grant).has(name)),
        );
      const granted = all((grant) => grant.granted);
      const options = all((grant) => grant.options);
      const Permissions = (params?.Permissions ?? granted).filter((name) =>
        granted.includes(name),
      );
      // A grant that is left on some of the columns still exists. Otherwise,
      // create would find it there and refuse to take it over.
      const some = (params?.Permissions ?? values.Permissions).some((name) =>
        held.some((grant) => grant.granted.has(name)),
      );
      if (!some) {
        throw new ResourceNotFoundError(
          "LakeFormationPermissionGrant was not found",
        );
      }
      const wanted = params ? params.PermissionsWithGrantOption : options;
      return {
        ...key,
        Permissions,
        ...(wanted && {
          PermissionsWithGrantOption: wanted.filter((name) =>
            options.includes(name),
          ),
        }),
      };
    },

    // Each attempt starts from the live permissions, so it can go on after an
    // attempt that was interrupted between two calls.
    update: async (key, _patch, params, state) => {
      const { Permissions, PermissionsWithGrantOption: options = [] } = params;
      checkOptions(Permissions, options);
      const held = await liveGrants(key);
      const lacks = (name: Permission) =>
        held.some(({ granted }) => !granted.has(name));
      const lacksOption = (name: Permission) =>
        held.some((grant) => !grant.options.has(name));
      const has = (name: Permission) =>
        held.some(({ granted }) => granted.has(name));
      const hasOption = (name: Permission) =>
        held.some((grant) => grant.options.has(name));

      const addedOptions = options.filter(lacksOption);
      const added = Permissions.filter(
        (name) => lacks(name) || addedOptions.includes(name),
      );
      if (added.length > 0) await grant(key, added, addedOptions);

      const removed = (state.Permissions ?? []).filter(
        (name) => !Permissions.includes(name) && has(name),
      );
      if (removed.length > 0) {
        await revoke(key, held, removed);
      }

      // AWS doesn't say how to revoke only the grant option, because a revoke
      // must name permissions. So this revokes the permission with its option,
      // and grants it again without.
      const withoutOption = (state.PermissionsWithGrantOption ?? []).filter(
        (name) =>
          Permissions.includes(name) &&
          !options.includes(name) &&
          hasOption(name),
      );
      if (withoutOption.length > 0) {
        await revoke(key, held, withoutOption);
        await grant(key, withoutOption, []);
      }
    },

    delete: async (key, state) => {
      const held = await orMissing(liveGrants(key));
      if (held) await revoke(key, held, state.Permissions ?? []);
    },
  });

export type LakeFormationPermissionGrantInstance = InstanceType<
  typeof LakeFormationPermissionGrant
>;

// The blueprint doesn't list the error that ListPermissions has for a resource
// that is gone.
const { read } = callsByCode({ EntityNotFoundException: "not found" });

/** What the principal has on the resource, or on one of its columns. */
type Grant = {
  column?: string;
  granted: Set<Permission>;
  options: Set<Permission>;
};

type Entry = ListPermissionsOutput["PrincipalResourcePermissions"][number];

function checkOptions(granted: Permission[], options: Permission[]): void {
  const extra = options.filter((name) => !granted.includes(name));
  if (extra.length > 0) {
    throw new Error(
      `PermissionsWithGrantOption has ${extra.join(", ")}, which Permissions doesn't have. Add them to Permissions too.`,
    );
  }
}

const request = (
  key: LakeFormationPermissionGrantKey,
  Permissions: Permission[],
  PermissionsWithGrantOption: Permission[],
): GrantPermissionsInput => ({
  CatalogId: key.CatalogId,
  Principal: key.Principal,
  Resource: withCatalog(key.Resource, key.CatalogId),
  Condition: key.Condition,
  Permissions,
  PermissionsWithGrantOption,
});

const grant = (
  key: LakeFormationPermissionGrantKey,
  names: Permission[],
  options: Permission[],
) =>
  change(() =>
    lakeFormationClient().grantPermissions(request(key, names, options)),
  );

/** Revokes the permissions that the principal still has, with their options. */
async function revoke(
  key: LakeFormationPermissionGrantKey,
  held: Grant[],
  names: Permission[],
): Promise<void> {
  const groups = inGroups(held, ({ granted, options }) => {
    const live = names.filter((name) => granted.has(name));
    return live.length > 0
      ? { live, options: live.filter((name) => options.has(name)) }
      : undefined;
  });
  for (const { request: own, columns } of groups) {
    const Resource = withColumns(key.Resource, columns);
    await remove(() =>
      lakeFormationClient().revokePermissions(
        request({ ...key, Resource }, own.live, own.options),
      ),
    );
  }
}

/**
 * Lists the explicit grants of the principal on the resource. Lake Formation
 * can list grants on several columns together or apart, so this returns an
 * entry for each column of the config.
 */
async function liveGrants(
  key: LakeFormationPermissionGrantKey,
): Promise<Grant[]> {
  const entries = await listEntries(key);
  const columns = key.Resource.TableWithColumns?.ColumnNames;
  const collect = (matches: (entry: Entry) => boolean, column?: string) => {
    const own = entries.filter(matches);
    return {
      column,
      granted: new Set(own.flatMap(({ Permissions }) => Permissions ?? [])),
      options: new Set(
        own.flatMap((entry) => entry.PermissionsWithGrantOption ?? []),
      ),
    };
  };
  if (!columns) {
    const wanted = targetText(key.Resource, key.CatalogId);
    return [
      collect(
        ({ Resource }) =>
          Resource !== undefined &&
          targetText(Resource, key.CatalogId) === wanted,
      ),
    ];
  }
  const table = (target: Target) =>
    targetText(
      {
        TableWithColumns: {
          ...target.TableWithColumns!,
          ColumnNames: undefined,
          ColumnWildcard: undefined,
        },
      },
      key.CatalogId,
    );
  const wanted = table(key.Resource);
  return columns.map((column) =>
    collect(
      ({ Resource }) =>
        Boolean(Resource?.TableWithColumns?.ColumnNames?.includes(column)) &&
        table(Resource!) === wanted,
      column,
    ),
  );
}

async function listEntries(
  key: LakeFormationPermissionGrantKey,
): Promise<Entry[]> {
  const { CatalogId, Principal, Condition } = key;
  const { TableWithColumns, ...others } = withCatalog(key.Resource, CatalogId);
  // The list takes a table, and then has the grants on its columns too. With a
  // principal, it would also have permissions that come from other grants.
  const Resource: Target = TableWithColumns
    ? {
        Table: {
          CatalogId: TableWithColumns.CatalogId,
          DatabaseName: TableWithColumns.DatabaseName,
          Name: TableWithColumns.Name,
        },
      }
    : others;
  const entries: Entry[] = [];
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await read("LakeFormationPermissionGrant", () =>
      lakeFormationClient().listPermissions({ CatalogId, Resource, NextToken }),
    );
    entries.push(...(page.PrincipalResourcePermissions ?? []));
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The list of permissions returned the same page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return entries.filter(
    (entry) =>
      entry.Principal?.DataLakePrincipalIdentifier ===
        Principal.DataLakePrincipalIdentifier &&
      (entry.Condition?.Expression || undefined) === Condition?.Expression,
  );
}
