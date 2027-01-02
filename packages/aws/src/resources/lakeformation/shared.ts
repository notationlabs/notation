import * as v from "valibot";
import { isPlainObject } from "@notation/resource";
import type { GrantPermissionsInput } from "@notation/blueprints-aws-lakeformation";
import { canonical } from "src/resources/utils/live-form";

export type Target = GrantPermissionsInput["Resource"];

/** The ID of a Data Catalog, which is usually the ID of the account. */
export const catalogId = v.pipe(v.string(), v.minLength(1), v.maxLength(255));

export const entityName = v.pipe(v.string(), v.minLength(1), v.maxLength(255));

/** Glue stores the names of databases and tables in lowercase. */
export const glueName = v.pipe(
  entityName,
  v.regex(
    /^[^A-Z]+$/,
    "Expected a name in lowercase, because Glue stores it that way",
  ),
);

const lowercase = v.check(
  (text: string) => text === text.toLowerCase(),
  "Expected lowercase, because Lake Formation stores the keys and values of LF-Tags that way",
);

export const tagKey = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(128),
  v.regex(
    /^[\p{L}\p{Z}\p{N}_.:/=+\-@%]*$/u,
    "Expected letters, digits, spaces and _ . : / = + - @ %",
  ),
  lowercase,
);

export const tagValue = v.pipe(
  v.string(),
  v.maxLength(256),
  v.regex(
    /^[\p{L}\p{Z}\p{N}_.:*/=+\-@%]*$/u,
    "Expected letters, digits, spaces and _ . : * / = + - @ %",
  ),
  lowercase,
);

export const columnNames = v.pipe(
  v.array(entityName),
  v.minLength(1),
  v.check(
    (names) => new Set(names).size === names.length,
    "Expected each column once",
  ),
);

/** Whether two lists have the same entries, in any order. */
export const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((entry) => b.includes(entry));

/**
 * Returns the resource with the ID of the catalog in it, as Lake Formation
 * returns it.
 */
export function withCatalog(target: Target, CatalogId: string): Target {
  return Object.fromEntries(
    Object.entries(target).flatMap(([kind, members]) => {
      if (members === undefined) return [];
      const name =
        kind === "Catalog"
          ? "Id"
          : kind === "DataCellsFilter"
            ? "TableCatalogId"
            : "CatalogId";
      return [[kind, { [name]: CatalogId, ...definedMembers(members) }]];
    }),
  );
}

/**
 * Puts the columns for which a call is the same together, so that one call can
 * change all of them. A resource without columns is a single group.
 */
export function inGroups<T extends { column?: string }, Request>(
  places: T[],
  requestOf: (place: T) => Request | undefined,
): { request: Request; columns: string[] }[] {
  const groups = new Map<string, { request: Request; columns: string[] }>();
  for (const place of places) {
    const request = requestOf(place);
    if (request === undefined) continue;
    const name = text(request);
    const group = groups.get(name) ?? { request, columns: [] };
    if (place.column !== undefined) group.columns.push(place.column);
    groups.set(name, group);
  }
  return [...groups.values()];
}

/** Returns the resource with only some of its columns. */
export const withColumns = <T extends Pick<Target, "TableWithColumns">>(
  target: T,
  ColumnNames: string[],
): T =>
  ColumnNames.length > 0
    ? {
        ...target,
        TableWithColumns: { ...target.TableWithColumns, ColumnNames },
      }
    : target;

const definedMembers = (members: object) =>
  Object.fromEntries(
    Object.entries(members).filter(([, value]) => value != null),
  );

/**
 * Returns text that is equal for two resources that mean the same. Lists have
 * no order. All tables, all functions and all columns can be written in more
 * than one way.
 */
export function targetText(target: Target, CatalogId: string): string {
  const full = withCatalog(target, CatalogId);
  const { TableWithColumns: columns, Table, UserDefinedFunction } = full;
  if (
    columns?.ColumnWildcard &&
    !columns.ColumnWildcard.ExcludedColumnNames?.length
  ) {
    const { ColumnWildcard: _all, ColumnNames: _names, ...table } = columns;
    return text({ Table: table });
  }
  if (Table?.TableWildcard) {
    return text({ Table: { ...Table, Name: undefined, TableWildcard: true } });
  }
  if (UserDefinedFunction?.UserDefinedFunctionWildcard) {
    return text({
      UserDefinedFunction: {
        ...UserDefinedFunction,
        Name: undefined,
        UserDefinedFunctionWildcard: true,
      },
    });
  }
  return text(full);
}

const text = (value: unknown) =>
  JSON.stringify(sorted(canonical(value, new Set())));

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, member]) => [name, sorted(member)]),
  );
}
