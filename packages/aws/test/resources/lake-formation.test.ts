import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LakeFormationDataCellsFilter,
  LakeFormationDataLakeSettings,
  LakeFormationLFTag,
  LakeFormationLFTagAssignment,
  LakeFormationPermissionGrant,
} from "src/resources/lakeformation";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const CatalogId = "123456789012";

type Entry = {
  Principal: { DataLakePrincipalIdentifier: string };
  Resource: Record<string, any>;
  Condition?: { Expression: string };
  Permissions: string[];
  PermissionsWithGrantOption: string[];
};

let settings: Record<string, any>;
let tag: string[] | undefined;
let filter: Record<string, any> | undefined;
/** The assigned tags, by `database`, `table` or the name of a column. */
let assigned: Record<string, Record<string, string>>;
/** The keys of the tags that Lake Formation fails to assign. */
let failing: string[];
let grants: Entry[];
let tableExists: boolean;
/** The errors of the next calls. They come after the call took effect. */
let lostReplies: Record<string, Error[]>;
/** What happens in Lake Formation right after the next write of settings. */
let afterPut: (() => void) | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("EntityNotFoundException", "Entity not found.");
const lost = (call: string) => {
  const error = lostReplies[call]?.shift();
  if (error) throw error;
};
const placesOf = (Resource: any): string[] =>
  Resource.Database
    ? ["database"]
    : Resource.Table
      ? ["table"]
      : Resource.TableWithColumns.ColumnNames;
const listOf = (tags: Record<string, string> = {}) =>
  Object.entries(tags).map(([TagKey, value]) => ({
    CatalogId,
    TagKey,
    TagValues: [value],
  }));
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

beforeEach(() => {
  settings = {
    DataLakeAdmins: [],
    CreateDatabaseDefaultPermissions: [iamAccess],
    CreateTableDefaultPermissions: [iamAccess],
    Parameters: { CROSS_ACCOUNT_VERSION: "4", SET_CONTEXT: "TRUE" },
    TrustedResourceOwners: [],
  };
  tag = filter = undefined;
  assigned = {};
  failing = [];
  grants = [];
  tableExists = true;
  lostReplies = {};
  afterPut = undefined;
  fake = fakeDeploys(
    sdkClient("lakeformation", "LakeFormationClient"),
    [
      LakeFormationDataCellsFilter,
      LakeFormationDataLakeSettings,
      LakeFormationLFTag,
      LakeFormationLFTagAssignment,
      LakeFormationPermissionGrant,
    ],
    {
      GetDataLakeSettings() {
        lost("GetDataLakeSettings");
        return { DataLakeSettings: settings };
      },
      PutDataLakeSettings({ DataLakeSettings }) {
        settings = DataLakeSettings;
        afterPut?.();
        afterPut = undefined;
        lost("PutDataLakeSettings");
      },

      GetLFTag({ TagKey }) {
        if (!tag) throw missing();
        return { CatalogId, TagKey, TagValues: tag };
      },
      CreateLFTag({ TagValues }) {
        tag = [...TagValues].reverse();
        lost("CreateLFTag");
      },
      UpdateLFTag({ TagValuesToAdd }) {
        tag!.push(...TagValuesToAdd);
      },
      DeleteLFTag() {
        if (!tag) throw missing();
        tag = undefined;
      },

      GetDataCellsFilter() {
        if (!filter) throw missing();
        return { DataCellsFilter: { ...filter, VersionId: "1" } };
      },
      CreateDataCellsFilter({ TableData }) {
        if (filter) throw awsError("AlreadyExistsException");
        filter = TableData;
        lost("CreateDataCellsFilter");
      },
      UpdateDataCellsFilter({ TableData }) {
        filter = TableData;
      },
      DeleteDataCellsFilter() {
        if (!filter) throw missing();
        filter = undefined;
      },

      GetResourceLFTags({ Resource, ShowAssignedLFTags }) {
        expect(ShowAssignedLFTags).toBe(true);
        if (!tableExists) throw missing();
        return {
          LFTagOnDatabase: listOf(assigned.database),
          LFTagsOnTable: listOf(assigned.table),
          LFTagsOnColumns: (
            Resource.TableWithColumns?.ColumnNames ?? []
          ).flatMap((Name: string) =>
            assigned[Name] ? [{ Name, LFTags: listOf(assigned[Name]) }] : [],
          ),
        };
      },
      AddLFTagsToResource({ Resource, LFTags }) {
        if (!tableExists) throw missing();
        const bad = LFTags.filter((entry: any) =>
          failing.includes(entry.TagKey),
        );
        for (const place of placesOf(Resource)) {
          for (const entry of LFTags) {
            if (bad.includes(entry)) continue;
            (assigned[place] ??= {})[entry.TagKey] = entry.TagValues[0];
          }
        }
        return {
          Failures: bad.map((LFTag: any) => ({
            LFTag,
            Error: { ErrorCode: "AccessDenied", ErrorMessage: "No ASSOCIATE." },
          })),
        };
      },
      RemoveLFTagsFromResource({ Resource, LFTags }) {
        for (const place of placesOf(Resource)) {
          for (const { TagKey, TagValues } of LFTags) {
            expect(assigned[place]?.[TagKey]).toBe(TagValues[0]);
            delete assigned[place]![TagKey];
          }
        }
        return { Failures: [] };
      },

      // Two pages, to check that the read takes both.
      ListPermissions({ Principal, Resource, NextToken }) {
        expect(Principal).toBeUndefined();
        expect(Resource.TableWithColumns).toBeUndefined();
        if (!tableExists) throw missing();
        return NextToken
          ? { PrincipalResourcePermissions: grants.slice(1), NextToken: "" }
          : {
              PrincipalResourcePermissions: grants.slice(0, 1),
              NextToken: "2",
            };
      },
      GrantPermissions({ CatalogId: _, ...input }) {
        const entry = grants.find(
          (other) =>
            same(other.Principal, input.Principal) &&
            same(other.Resource, input.Resource) &&
            same(other.Condition, input.Condition),
        );
        const { Permissions, PermissionsWithGrantOption } = input;
        if (!entry) grants.push(input);
        else {
          entry.Permissions.push(...Permissions);
          entry.PermissionsWithGrantOption.push(...PermissionsWithGrantOption);
        }
        lost("GrantPermissions");
      },
      RevokePermissions(input) {
        const { Permissions, PermissionsWithGrantOption } = input;
        const entry = grants.find(
          (other) =>
            same(other.Principal, input.Principal) &&
            same(other.Resource, input.Resource),
        );
        if (!entry) throw awsError("InvalidInputException", "No permissions.");
        for (const name of Permissions) {
          expect(entry.Permissions).toContain(name);
        }
        entry.Permissions = entry.Permissions.filter(
          (name) => !Permissions.includes(name),
        );
        entry.PermissionsWithGrantOption =
          entry.PermissionsWithGrantOption.filter(
            (name) => !PermissionsWithGrantOption.includes(name),
          );
        grants = grants.filter((other) => other.Permissions.length > 0);
        lost("RevokePermissions");
      },
    },
  );
});

afterEach(() => fake.restore());

type ConfigOf<Class extends new (id: string, options: any) => unknown> =
  ConstructorParameters<Class>[1]["config"];

const deployer =
  <Class extends new (id: string, options: any) => any>(Resource: Class) =>
  (config: ConfigOf<Class>) =>
    fake.deploy(() => {
      new Resource("subject", { config });
    });
const calls = () => fake.takeWrites().map(([call]) => call);
const inputs = () => fake.takeWrites().map(([, input]) => input);
const timeout = () => awsError("InternalServiceException", "Internal.", 500);

const person = (name: string) => ({
  DataLakePrincipalIdentifier: `arn:aws:iam::${CatalogId}:role/${name}`,
});
const iamAccess = {
  Principal: { DataLakePrincipalIdentifier: "IAM_ALLOWED_PRINCIPALS" },
  Permissions: ["ALL"],
};

describe("LakeFormationDataLakeSettings", () => {
  const deploy = deployer(LakeFormationDataLakeSettings);

  it("changes only what the config has, and then nothing", async () => {
    settings.ExternalDataFilteringAllowList = [person("emr")];
    const config = {
      CatalogId,
      DataLakeAdmins: [person("admin")],
      CreateTableDefaultPermissions: [],
      Parameters: { CROSS_ACCOUNT_VERSION: "5" },
    };
    await deploy(config);
    expect(calls()).toEqual(["PutDataLakeSettings"]);
    expect(settings).toMatchObject({
      DataLakeAdmins: [person("admin")],
      CreateDatabaseDefaultPermissions: [iamAccess],
      CreateTableDefaultPermissions: [],
      Parameters: { CROSS_ACCOUNT_VERSION: "5", SET_CONTEXT: "TRUE" },
      ExternalDataFilteringAllowList: [person("emr")],
    });
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("keeps a setting that someone made after the last deploy", async () => {
    await deploy({ CatalogId, DataLakeAdmins: [person("admin")] });
    settings.ReadOnlyAdmins = [person("auditor")];
    settings.IdpSettings = { Scope: [person("x")], UseIAMRoleGrants: false };
    await deploy({
      CatalogId,
      DataLakeAdmins: [person("admin"), person("second")],
      IdpSettings: { UseIAMRoleGrants: true },
    });
    expect(settings).toMatchObject({
      ReadOnlyAdmins: [person("auditor")],
      IdpSettings: { Scope: [person("x")], UseIAMRoleGrants: true },
    });
  });

  it("refuses to remove an administrator that it never had", async () => {
    settings.DataLakeAdmins = [person("first")];
    const config = { CatalogId, DataLakeAdmins: [person("admin")] };
    await expect(deploy(config)).rejects.toThrow(
      /DataLakeAdmins has arn:\S+role\/first\. Add each/,
    );
    expect(calls()).toEqual([]);

    const both = [person("admin"), person("first")];
    await deploy({ CatalogId, DataLakeAdmins: both });
    calls();
    settings.DataLakeAdmins = [...both, person("later")];
    await deploy({ CatalogId, DataLakeAdmins: both });
    for (const change of [
      { DataLakeAdmins: [person("admin")] },
      { DataLakeAdmins: both, AllowExternalDataFiltering: true },
    ]) {
      await expect(deploy({ CatalogId, ...change })).rejects.toThrow(
        /DataLakeAdmins has arn:\S+role\/later\. Add each/,
      );
    }
    expect(calls()).toEqual([]);
    expect(settings.DataLakeAdmins).toHaveLength(3);
  });

  const guarded: [string, (names: string[]) => Record<string, any>][] = [
    ...[
      "DataLakeAdmins",
      "ReadOnlyAdmins",
      "ExternalDataFilteringAllowList",
    ].map((name): [string, (names: string[]) => Record<string, any>] => [
      name,
      (names) => ({ [name]: names.map(person) }),
    ]),
    ["TrustedResourceOwners", (names) => ({ TrustedResourceOwners: names })],
    [
      "AuthorizedSessionTagValueList",
      (names) => ({ AuthorizedSessionTagValueList: names }),
    ],
    [
      "IdpSettings.Scope",
      (names) => ({ IdpSettings: { Scope: names.map(person) } }),
    ],
  ];

  describe.each(guarded)("%s", (_, listOfNames) => {
    const deployNames = (...names: string[]) =>
      deploy({ CatalogId, ...listOfNames(names) });
    const addLater = (...names: string[]) =>
      Object.assign(settings, listOfNames([...names, "later"]));

    it.each(["create", "update"])(
      "keeps an entry added after a failed read of the %s",
      async (operation) => {
        if (operation === "update") await deployNames("a");
        // The first read is the one before the write.
        afterPut = () => {
          lostReplies.GetDataLakeSettings = [awsError("AccessDeniedException")];
        };
        await expect(deployNames("a", "b")).rejects.toThrow("AccessDenied");
        addLater("a", "b");
        calls();
        await deployNames("a", "b");
        await expect(deployNames("a")).rejects.toThrow("later. Add each");
        expect(calls()).toEqual([]);
        expect(settings).toMatchObject(listOfNames(["a", "b", "later"]));
      },
    );

    it.each(["create", "update"])(
      "keeps an entry added between the %s and its read",
      async (operation) => {
        if (operation === "update") await deployNames("a");
        afterPut = () => addLater("a", "b");
        await deployNames("a", "b");
        calls();
        await deployNames("a", "b");
        await expect(deployNames("a")).rejects.toThrow("later. Add each");
        expect(calls()).toEqual([]);
        expect(settings).toMatchObject(listOfNames(["a", "b", "later"]));
      },
    );

    it("removes its own entry after a failed read, and restores one", async () => {
      afterPut = () => {
        lostReplies.GetDataLakeSettings = [awsError("AccessDeniedException")];
      };
      await expect(deployNames("a", "b")).rejects.toThrow("AccessDenied");
      await deployNames("a");
      expect(settings).toMatchObject(listOfNames(["a"]));
      Object.assign(settings, listOfNames([]));
      await deployNames("a");
      expect(settings).toMatchObject(listOfNames(["a"]));
    });
  });

  it("removes an administrator that the code had, but not all", async () => {
    const both = [person("admin"), person("first")];
    await deploy({ CatalogId, DataLakeAdmins: both });
    await deploy({ CatalogId, DataLakeAdmins: [person("admin")] });
    expect(settings.DataLakeAdmins).toEqual([person("admin")]);
    await expect(deploy({ CatalogId, DataLakeAdmins: [] })).rejects.toThrow();
    await deploy({ CatalogId });
    expect(settings.DataLakeAdmins).toEqual([person("admin")]);
  });

  it("changes nothing when it is deleted", async () => {
    await deploy({ CatalogId, DataLakeAdmins: [person("admin")] });
    calls();
    await fake.destroy();
    expect(calls()).toEqual([]);
    expect(settings.DataLakeAdmins).toEqual([person("admin")]);
  });

  it("doesn't take over an administrator after a lost reply", async () => {
    const config = { CatalogId, DataLakeAdmins: [person("admin")] };
    lostReplies.PutDataLakeSettings = Array.from({ length: 9 }, timeout);
    await expect(deploy(config)).rejects.toThrow();
    lostReplies = {};
    settings.DataLakeAdmins.push(person("other"));
    await expect(deploy(config)).rejects.toThrow("role/other");
    expect(settings.DataLakeAdmins).toHaveLength(2);
  });
});

describe("LakeFormationLFTag", () => {
  const deploy = deployer(LakeFormationLFTag);
  const key = { CatalogId, TagKey: "team" };

  it("adds values, and leaves those of others alone", async () => {
    await deploy({ ...key, TagValues: ["a", "b"] });
    await deploy({ ...key, TagValues: ["a", "b"] });
    expect(calls()).toEqual(["CreateLFTag"]);
    tag!.push("other");
    await deploy({ ...key, TagValues: ["a", "b"] });
    expect(calls()).toEqual([]);
    await deploy({ ...key, TagValues: ["a", "b", "c"] });
    expect(inputs()).toEqual([{ ...key, TagValuesToAdd: ["c"] }]);
    expect(tag).toContain("other");
  });

  it("refuses to remove a value until someone else has", async () => {
    await deploy({ ...key, TagValues: ["a", "b"] });
    calls();
    const smaller = { ...key, TagValues: ["a", "c"] };
    await expect(deploy(smaller)).rejects.toThrow('Remove "b" from');
    expect(calls()).toEqual([]);
    tag = ["a"];
    await deploy(smaller);
    expect(calls()).toEqual(["UpdateLFTag"]);
  });

  it("doesn't take over a tag, also after a lost reply", async () => {
    tag = ["a"];
    const config = { ...key, TagValues: ["a"] };
    await expect(deploy(config)).rejects.toThrow("already has an LF-Tag");
    tag = undefined;
    lostReplies.CreateLFTag = Array.from({ length: 9 }, timeout);
    await expect(deploy(config)).rejects.toThrow();
    lostReplies = {};
    await expect(deploy(config)).rejects.toThrow("already has an LF-Tag");
    await expect(fake.destroy()).rejects.toThrow("Check ownership");
    expect(tag).toEqual(["a"]);
  });

  it("refuses uppercase, which Lake Formation would change", async () => {
    await expect(deploy({ ...key, TagValues: ["Sales"] })).rejects.toThrow(
      "lowercase",
    );
  });
});

describe("LakeFormationDataCellsFilter", () => {
  const deploy = deployer(LakeFormationDataCellsFilter);
  const base = {
    TableCatalogId: CatalogId,
    DatabaseName: "sales",
    TableName: "orders",
    Name: "europe",
    RowFilter: { FilterExpression: "region = 'EU'" },
  };

  it("creates, changes and deletes a filter", async () => {
    const config = { ...base, ColumnNames: ["id", "region"] };
    await deploy(config);
    filter!.ColumnNames = ["region", "id"];
    await deploy(config);
    expect(calls()).toEqual(["CreateDataCellsFilter"]);

    await deploy({
      ...base,
      RowFilter: { AllRowsWildcard: {} },
      ColumnWildcard: { ExcludedColumnNames: ["email"] },
    });
    expect(calls()).toEqual(["UpdateDataCellsFilter"]);
    expect(filter!.ColumnNames).toBeUndefined();
    expect(filter!.RowFilter).toEqual({ AllRowsWildcard: {} });
    await fake.destroy();
    expect(filter).toBeUndefined();
  });

  it.each([
    ["all columns", { ColumnWildcard: {}, ColumnNames: undefined }],
    ["another column", { ColumnNames: ["id", "email"] }],
    ["all rows", { RowFilter: { AllRowsWildcard: {} } }],
  ])("closes access to %s that someone opened", async (_, drift) => {
    await deploy({ ...base, ColumnNames: ["id"] });
    calls();
    Object.assign(filter!, drift);
    await deploy({ ...base, ColumnNames: ["id"] });
    expect(calls()).toEqual(["UpdateDataCellsFilter"]);
    expect(filter).toMatchObject({ ...base, ColumnNames: ["id"] });
    expect(filter!.ColumnWildcard).toBeUndefined();
  });

  it("restores a wildcard that someone replaced by columns", async () => {
    const config = { ...base, ColumnWildcard: {} };
    await deploy(config);
    await deploy(config);
    expect(calls()).toEqual(["CreateDataCellsFilter"]);
    filter = { ...base, ColumnNames: ["id"] };
    await deploy(config);
    expect(filter!.ColumnWildcard).toEqual({});
  });

  it("needs one kind of columns, and a filter that is new", async () => {
    await expect(deploy(base)).rejects.toThrow("Set either ColumnNames or");
    filter = { ...base, ColumnNames: ["id"] };
    await expect(deploy({ ...base, ColumnNames: ["id"] })).rejects.toThrow(
      "already has a data cells filter europe",
    );
    await fake.destroy();
    expect(filter).toBeDefined();
  });
});

describe("LakeFormationLFTagAssignment", () => {
  const deploy = deployer(LakeFormationLFTagAssignment);
  const Resource = { Table: { DatabaseName: "sales", Name: "orders" } };
  const config = (LFTags: Record<string, string>) => ({
    CatalogId,
    Resource,
    LFTags,
  });

  it("changes its own tags, and leaves those of others alone", async () => {
    assigned.table = { other: "x" };
    await deploy(config({ team: "a", level: "public" }));
    await deploy(config({ team: "a", level: "public" }));
    expect(calls()).toEqual(["AddLFTagsToResource"]);
    await deploy(config({ level: "private", domain: "shop" }));
    expect(calls()).toEqual([
      "AddLFTagsToResource",
      "RemoveLFTagsFromResource",
    ]);
    expect(assigned.table).toEqual({
      other: "x",
      level: "private",
      domain: "shop",
    });
    // Someone else has given this one another value, so it isn't ours now.
    assigned.table!.domain = "changed";
    await fake.destroy();
    expect(assigned.table).toEqual({ other: "x", domain: "changed" });
  });

  it("restores a tag on each column", async () => {
    const columns = {
      CatalogId,
      Resource: {
        TableWithColumns: {
          DatabaseName: "sales",
          Name: "orders",
          ColumnNames: ["id", "email"],
        },
      },
      LFTags: { level: "private" },
    };
    await deploy(columns);
    assigned.email = { level: "public" };
    await deploy(columns);
    expect(assigned).toEqual({
      id: { level: "private" },
      email: { level: "private" },
    });
    delete assigned.id!.level;
    calls();
    await fake.destroy();
    expect(inputs()).toEqual([
      expect.objectContaining({
        Resource: {
          TableWithColumns: {
            CatalogId,
            DatabaseName: "sales",
            Name: "orders",
            ColumnNames: ["email"],
          },
        },
      }),
    ]);
  });

  it("doesn't take over a tag, on create or on update", async () => {
    assigned.table = { team: "a" };
    await expect(deploy(config({ team: "a" }))).rejects.toThrow(
      "already has the LF-Tags team",
    );
    await deploy(config({ level: "public" }));
    calls();
    await expect(
      deploy(config({ level: "public", team: "b" })),
    ).rejects.toThrow("other values of the LF-Tags team");
    expect(calls()).toEqual([]);
  });

  it("records the tags that worked, and finishes the others", async () => {
    failing = ["level"];
    const both = config({ team: "a", level: "public" });
    await expect(deploy(both)).rejects.toThrow("No ASSOCIATE.");
    expect(assigned.table).toEqual({ team: "a" });
    failing = [];
    // The first deploy finishes the read, and the next one compares.
    await deploy(both);
    await deploy(both);
    expect(assigned.table).toEqual({ team: "a", level: "public" });
    await fake.destroy();
    expect(assigned.table).toEqual({});
  });

  it("fails if no tag worked, or if the table is missing", async () => {
    failing = ["team"];
    await expect(deploy(config({ team: "a" }))).rejects.toThrow(
      "No ASSOCIATE.",
    );
    tableExists = false;
    await expect(deploy(config({ team: "a" }))).rejects.toThrow(
      "Entity not found.",
    );
  });

  it("can be destroyed after its table is gone", async () => {
    await deploy(config({ team: "a" }));
    tableExists = false;
    calls();
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});

describe("LakeFormationPermissionGrant", () => {
  const deploy = deployer(LakeFormationPermissionGrant);
  const Principal = person("analyst");
  const table = { CatalogId, DatabaseName: "sales", Name: "orders" };
  const key = {
    CatalogId,
    Principal,
    Resource: { Table: { DatabaseName: "sales", Name: "orders" } },
  };
  const entry = (edit: Partial<Entry> = {}): Entry => ({
    Principal,
    Resource: { Table: table },
    Permissions: ["SELECT"],
    PermissionsWithGrantOption: [],
    ...edit,
  });

  it("changes only its own permissions", async () => {
    grants = [
      entry({ Principal: person("someone") }),
      entry({ Permissions: ["DROP"] }),
    ];
    await deploy({ ...key, Permissions: ["SELECT", "INSERT"] });
    await deploy({ ...key, Permissions: ["SELECT", "INSERT"] });
    expect(calls()).toEqual(["GrantPermissions"]);
    await deploy({ ...key, Permissions: ["SELECT", "DESCRIBE"] });
    expect(inputs()).toEqual([
      expect.objectContaining({ Permissions: ["DESCRIBE"] }),
      expect.objectContaining({ Permissions: ["INSERT"] }),
    ]);
    await fake.destroy();
    expect(grants).toEqual([
      entry({ Principal: person("someone") }),
      entry({ Permissions: ["DROP"] }),
    ]);
  });

  it("adds and removes the grant option", async () => {
    await deploy({ ...key, Permissions: ["SELECT"] });
    await deploy({
      ...key,
      Permissions: ["SELECT"],
      PermissionsWithGrantOption: ["SELECT"],
    });
    expect(grants[0]!.PermissionsWithGrantOption).toEqual(["SELECT"]);
    calls();
    await deploy({ ...key, Permissions: ["SELECT"] });
    expect(calls()).toEqual(["RevokePermissions", "GrantPermissions"]);
    expect(grants).toEqual([entry()]);
    await expect(
      deploy({
        ...key,
        Permissions: ["SELECT"],
        PermissionsWithGrantOption: ["INSERT"],
      }),
    ).rejects.toThrow("PermissionsWithGrantOption has INSERT");
  });

  it("gives access again after an interrupted change", async () => {
    await deploy({
      ...key,
      Permissions: ["SELECT"],
      PermissionsWithGrantOption: ["SELECT"],
    });
    lostReplies.RevokePermissions = [awsError("AccessDeniedException")];
    const without = { ...key, Permissions: ["SELECT" as const] };
    await expect(deploy(without)).rejects.toThrow();
    expect(grants).toEqual([]);
    await deploy(without);
    expect(grants).toEqual([entry()]);
  });

  it("doesn't take over a permission, also after a lost reply", async () => {
    // Lake Formation can list all columns in place of the table.
    grants = [
      entry({
        Resource: { TableWithColumns: { ...table, ColumnWildcard: {} } },
      }),
    ];
    const config = { ...key, Permissions: ["SELECT" as const] };
    await expect(deploy(config)).rejects.toThrow("already has the permissions");
    grants = [];
    lostReplies.GrantPermissions = Array.from({ length: 9 }, timeout);
    await expect(deploy(config)).rejects.toThrow();
    lostReplies = {};
    await expect(deploy(config)).rejects.toThrow("already has the permissions");
    await expect(fake.destroy()).rejects.toThrow("Check ownership");
    expect(grants).toHaveLength(1);
  });

  it("finds the grants on columns, together or apart", async () => {
    const columns = {
      CatalogId,
      Principal,
      Resource: {
        TableWithColumns: {
          DatabaseName: "sales",
          Name: "orders",
          ColumnNames: ["id", "email"],
        },
      },
      Permissions: ["SELECT" as const],
    };
    await deploy(columns);
    const on = (...ColumnNames: string[]) =>
      entry({ Resource: { TableWithColumns: { ...table, ColumnNames } } });
    grants = [on("email"), on("id")];
    await deploy(columns);
    expect(calls()).toEqual(["GrantPermissions"]);
    // One column has lost its grant. The other one must not block the deploy.
    grants = [on("id")];
    await deploy(columns);
    expect(calls()).toEqual(["GrantPermissions"]);
    await fake.destroy();
    expect(calls()).toContain("RevokePermissions");
  });

  it("tells a grant with a condition apart", async () => {
    const Condition = { Expression: 'context.department == "sales"' };
    grants = [entry()];
    const config = { ...key, Condition, Permissions: ["SELECT" as const] };
    await deploy(config);
    await deploy(config);
    expect(calls()).toEqual(["GrantPermissions"]);
    expect(grants).toEqual([entry(), entry({ Condition })]);
  });

  it("can be destroyed after its table is gone", async () => {
    await deploy({ ...key, Permissions: ["SELECT"] });
    tableExists = false;
    calls();
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("needs exactly one resource", async () => {
    await expect(
      deploy({
        ...key,
        Resource: { ...key.Resource, Database: { Name: "sales" } },
        Permissions: ["SELECT"],
      }),
    ).rejects.toThrow("Expected exactly one of");
  });
});
