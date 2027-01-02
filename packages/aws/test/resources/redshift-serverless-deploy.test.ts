import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  RedshiftServerlessNamespace,
  RedshiftServerlessWorkgroup,
} from "src/resources/redshift-serverless";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = Record<string, any>;

const KEY = "arn:aws:kms:us-east-1:123456789012:key/";
const SECRET = "arn:aws:secretsmanager:us-east-1:123456789012:secret:admin";
const ROLE = "arn:aws:iam::123456789012:role/";
/** Settings that AWS takes in one request. Any other goes alone. */
const TOGETHER = [
  ["adminUsername", "adminUserPassword", "manageAdminPassword"],
  ["manageAdminPassword", "adminPasswordSecretKmsKeyId"],
  ["defaultIamRoleArn", "iamRoles"],
];

let fake: ReturnType<typeof fakeDeploys>;
let namespace: Live | undefined;
let workgroup: Live | undefined;
let tags: Map<string, { key: string; value: string }[]>;
let snapshots: string[];
/** The next errors of calls that change something. */
let errors: Error[];
/** What the last call changes, and after how many reads. */
let later: { reads: number; change: () => void } | undefined;
/** Whether AWS accepts a change and then doesn't make it. */
let ignoresChanges: boolean;

const passTime = () => {
  if (!later || later.reads-- > 0) return;
  const { change } = later;
  later = undefined;
  change();
};
const write = () => {
  const error = errors.shift();
  if (error) throw error;
  if (later) throw refusal("ConflictException", 400, BUSY);
};
const BUSY =
  "There is an operation running on the namespace. Try to update the namespace after the operation completes.";

const modify = (live: Live, input: Live) => {
  const names = Object.keys(input);
  if (
    names.length > 1 &&
    !TOGETHER.some((group) => names.every((name) => group.includes(name)))
  ) {
    throw refusal("ValidationException", 400, `One setting, not ${names}`);
  }
  live.status = "MODIFYING";
  later = {
    reads: 2,
    change: () => {
      live.status = "AVAILABLE";
      if (ignoresChanges) return;
      const { adminUserPassword, manageAdminPassword, ...settings } = input;
      Object.assign(live, settings);
      if (manageAdminPassword !== undefined) {
        live.adminPasswordSecretArn = manageAdminPassword ? SECRET : undefined;
      }
    },
  };
};

const answers: Record<string, (input: any) => unknown> = {
  CreateNamespace(input) {
    write();
    const {
      adminUserPassword,
      manageAdminPassword,
      tags: list = [],
      kmsKeyId = "AWS_OWNED_KMS_KEY",
      iamRoles = [],
      ...settings
    } = input;
    namespace = {
      adminUsername: "admin",
      ...settings,
      kmsKeyId: kmsKeyId.replace(KEY, ""),
      iamRoles: iamRoles.map(
        (role: string) => `IamRole(applyStatus=in-sync, iamRoleArn=${role})`,
      ),
      adminPasswordSecretArn: manageAdminPassword ? SECRET : undefined,
      status: "MODIFYING",
      namespaceArn: "arn:aws:redshift-serverless:namespace/1",
      namespaceId: "ns-1",
    };
    tags.set(namespace!.namespaceArn, list);
    later = { reads: 1, change: () => (namespace!.status = "AVAILABLE") };
  },
  GetNamespace() {
    passTime();
    if (!namespace) throw refusal("ResourceNotFoundException");
    return { namespace };
  },
  UpdateNamespace({ namespaceName: _name, ...input }) {
    write();
    modify(namespace!, input);
  },
  DeleteNamespace() {
    write();
    namespace!.status = "DELETING";
    later = { reads: 2, change: () => (namespace = undefined) };
  },
  GetSnapshot({ snapshotName }) {
    if (!snapshots.includes(snapshotName)) {
      throw refusal("ResourceNotFoundException");
    }
    return { snapshot: { snapshotName } };
  },
  CreateWorkgroup(input) {
    write();
    const { tags: list = [], ...settings } = input;
    workgroup = {
      baseCapacity: 128,
      port: 5439,
      trackName: "current",
      enhancedVpcRouting: false,
      extraComputeForAutomaticOptimization: false,
      ...settings,
      configParameters: [
        { parameterKey: "datestyle", parameterValue: "ISO, MDY" },
        { parameterKey: "max_query_execution_time", parameterValue: "14400" },
        ...(input.configParameters ?? []),
      ],
      status: "CREATING",
      workgroupArn: "arn:aws:redshift-serverless:workgroup/1",
      workgroupId: "wg-1",
      endpoint: {
        address: "shop.redshift-serverless.amazonaws.com",
        port: 5439,
      },
    };
    tags.set(workgroup!.workgroupArn, list);
    later = { reads: 1, change: () => (workgroup!.status = "AVAILABLE") };
  },
  GetWorkgroup() {
    passTime();
    if (!workgroup) throw refusal("ResourceNotFoundException");
    return { workgroup };
  },
  UpdateWorkgroup({ workgroupName: _name, ...input }) {
    write();
    const { baseCapacity: base, maxCapacity: max } = { ...workgroup, ...input };
    if (max < base) throw refusal("ValidationException");
    modify(workgroup!, input);
  },
  DeleteWorkgroup() {
    write();
    workgroup!.status = "DELETING";
    later = { reads: 2, change: () => (workgroup = undefined) };
  },
  ListTagsForResource: ({ resourceArn }) => ({ tags: tags.get(resourceArn) }),
  TagResource({ resourceArn, tags: added }) {
    const keys = added.map(({ key }: { key: string }) => key);
    const kept = tags
      .get(resourceArn)!
      .filter(({ key }) => !keys.includes(key));
    tags.set(resourceArn, [...kept, ...added]);
  },
  UntagResource({ resourceArn, tagKeys }) {
    const kept = tags
      .get(resourceArn)!
      .filter(({ key }) => !tagKeys.includes(key));
    tags.set(resourceArn, kept);
  },
};

beforeEach(() => {
  namespace = undefined;
  workgroup = undefined;
  tags = new Map();
  snapshots = [];
  errors = [];
  later = undefined;
  ignoresChanges = false;
  fake = fakeDeploys(
    "redshift-serverless",
    "RedshiftServerlessClient",
    answers,
    [RedshiftServerlessNamespace, RedshiftServerlessWorkgroup],
  );
});
afterEach(() => fake.close());

describe("RedshiftServerlessNamespace", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof RedshiftServerlessNamespace>[1]
  >["config"];
  const base = { NamespaceName: "shop", FinalSnapshotName: "shop-final" };
  const declare =
    (config: object = {}) =>
    () =>
      void new RedshiftServerlessNamespace("data", {
        config: { ...base, ...config } as Config,
      });
  const deploy = (config?: object) => fake.deploy(declare(config));
  /** Deploys a namespace with a version of the password. */
  const deployPassword = (version: string, config: object = {}) =>
    fake.deploy(() => {
      vi.stubEnv("DB_PASSWORD", `Correct-horse-${version}`);
      const password = new sources.Env("password", {
        config: { key: "DB_PASSWORD", version },
      });
      declare({
        AdminUsername: "shop",
        AdminUserPassword: password.credentials.value,
        ...config,
      })();
    });
  const updates = () => fake.writes.splice(0).map(([, input]) => input);

  it("creates a namespace, waits for it, and then changes nothing", async () => {
    const config = {
      DbName: "shop",
      ManageAdminPassword: true,
      KmsKeyId: `${KEY}data`,
      DefaultIamRoleArn: `${ROLE}copy`,
      IamRoles: [`${ROLE}copy`, `${ROLE}unload`],
      LogExports: ["userlog"],
      Tags: { team: "shop" },
    };
    await deploy(config);
    expect(fake.writes).toEqual([
      [
        "CreateNamespace",
        expect.objectContaining({
          namespaceName: "shop",
          dbName: "shop",
          manageAdminPassword: true,
          kmsKeyId: `${KEY}data`,
          defaultIamRoleArn: `${ROLE}copy`,
          iamRoles: config.IamRoles,
          logExports: ["userlog"],
          tags: [{ key: "team", value: "shop" }],
        }),
      ],
    ]);
    expect((await fake.record("data")).output).toMatchObject({
      NamespaceId: "ns-1",
      AdminPasswordSecretArn: SECRET,
    });
    fake.writes.length = 0;
    // The fake returns only the ID of the key, and the roles as text.
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
  });

  it("changes one setting in each request, and waits for each", async () => {
    await deploy({
      DefaultIamRoleArn: `${ROLE}copy`,
      IamRoles: [`${ROLE}copy`],
      Tags: { team: "shop" },
    });
    fake.writes.length = 0;
    await deploy({
      ManageAdminPassword: true,
      AdminPasswordSecretKmsKeyId: "secret-key",
      DefaultIamRoleArn: `${ROLE}copy`,
      IamRoles: [`${ROLE}copy`, `${ROLE}unload`],
      LogExports: ["userlog", "connectionlog"],
      IdentityConfiguration: { identityFederation: { mode: "FEDERATED" } },
      KmsKeyId: "data-key",
      Tags: { owner: "web" },
    });
    const namespaceName = "shop";
    expect(fake.writes).toEqual([
      [
        "UpdateNamespace",
        {
          namespaceName,
          manageAdminPassword: true,
          adminPasswordSecretKmsKeyId: "secret-key",
        },
      ],
      [
        "UpdateNamespace",
        {
          namespaceName,
          defaultIamRoleArn: `${ROLE}copy`,
          iamRoles: [`${ROLE}copy`, `${ROLE}unload`],
        },
      ],
      [
        "UpdateNamespace",
        { namespaceName, logExports: ["userlog", "connectionlog"] },
      ],
      [
        "UpdateNamespace",
        {
          namespaceName,
          identityConfiguration: { identityFederation: { mode: "FEDERATED" } },
        },
      ],
      ["UpdateNamespace", { namespaceName, kmsKeyId: "data-key" }],
      [
        "UntagResource",
        { resourceArn: namespace!.namespaceArn, tagKeys: ["team"] },
      ],
      [
        "TagResource",
        {
          resourceArn: namespace!.namespaceArn,
          tags: [{ key: "owner", value: "web" }],
        },
      ],
    ]);
  });

  it("corrects what someone else changed", async () => {
    await deploy({ LogExports: [] });
    namespace!.logExports = ["userlog"];
    fake.writes.length = 0;
    await fake.deployWithDrift(declare({ LogExports: [] }));
    expect(updates()).toEqual([{ namespaceName: "shop", logExports: [] }]);
  });

  it("continues with the rest after a failed change", async () => {
    await deploy();
    const config = { ManageAdminPassword: true, LogExports: ["userlog"] };
    fake.writes.length = 0;
    // The first change succeeds, and the second one doesn't.
    const answer = answers.UpdateNamespace!;
    answers.UpdateNamespace = (input) => {
      if (input.logExports) throw refusal("ValidationException");
      return answer(input);
    };
    await expect(deploy(config)).rejects.toThrow("ValidationException");
    answers.UpdateNamespace = answer;
    fake.writes.length = 0;
    await deploy(config);
    expect(updates()).toEqual([
      { namespaceName: "shop", logExports: ["userlog"] },
    ]);
  });

  it("waits for another operation, and stops at any other conflict", async () => {
    await deploy();
    errors = [
      refusal("ConflictException", 400, BUSY),
      refusal("ConflictException", 400, BUSY),
    ];
    await deploy({ LogExports: ["userlog"] });
    expect(namespace!.logExports).toEqual(["userlog"]);

    errors = [refusal("ConflictException", 400, "No.")];
    fake.writes.length = 0;
    await expect(deploy({ LogExports: [] })).rejects.toThrow("No.");
    expect(fake.writes).toHaveLength(1);
  });

  it("fails when AWS doesn't make a change that it accepted", async () => {
    await deploy();
    ignoresChanges = true;
    await expect(deploy({ LogExports: ["userlog"] })).rejects.toThrow(
      "AWS accepted the change of LogExports",
    );
  });

  describe("the password", () => {
    const secrecy = async () =>
      `${fake.reported()}${JSON.stringify(await fake.record("data"))}`;

    it("only reaches the requests, together with the name", async () => {
      await deployPassword("1");
      expect(updates()).toEqual([
        expect.objectContaining({
          adminUsername: "shop",
          adminUserPassword: "Correct-horse-1",
        }),
      ]);
      await deployPassword("1", { LogExports: ["userlog"] });
      expect(updates()).toEqual([
        { namespaceName: "shop", logExports: ["userlog"] },
      ]);
      await deployPassword("2", {
        AdminUsername: "web",
        LogExports: ["userlog"],
      });
      expect(updates()).toEqual([
        {
          namespaceName: "shop",
          adminUsername: "web",
          adminUserPassword: "Correct-horse-2",
        },
      ]);
      expect(await secrecy()).not.toContain("Correct-horse");
    });

    it("doesn't show in an error", async () => {
      await deployPassword("1");
      errors = [
        refusal("ValidationException", 400, "Bad password Correct-horse-2"),
      ];
      const failed = await deployPassword("2").then(
        () => "",
        (error) => String(error),
      );
      expect(failed).toContain("Bad password");
      expect(failed).not.toContain("Correct-horse");
      expect(await secrecy()).not.toContain("Correct-horse");
      // The next deploy sends it again.
      fake.writes.length = 0;
      await deployPassword("2");
      expect(updates()).toHaveLength(1);
    });

    it("is refused as plain text", async () => {
      await expect(
        deploy({ AdminUsername: "shop", AdminUserPassword: "Correct-horse-1" }),
      ).rejects.toThrow("must be a credential");
      expect(fake.writes).toEqual([]);
      expect(await secrecy()).not.toContain("Correct-horse");
    });

    it("moves to Secrets Manager and back", async () => {
      await deployPassword("1");
      updates();
      await deploy({ AdminUsername: "shop", ManageAdminPassword: true });
      expect(updates()).toEqual([
        { namespaceName: "shop", manageAdminPassword: true },
      ]);
      await expect(deploy({ AdminUsername: "shop" })).rejects.toThrow(
        "needs an AdminUserPassword",
      );
      await expect(
        deploy({ AdminUsername: "web", ManageAdminPassword: true }),
      ).rejects.toThrow("only change AdminUsername together");
      expect(updates()).toEqual([]);

      await deployPassword("2");
      expect(updates()).toEqual([
        {
          namespaceName: "shop",
          adminUsername: "shop",
          adminUserPassword: "Correct-horse-2",
          manageAdminPassword: false,
        },
      ]);
      expect(namespace!.adminPasswordSecretArn).toBeUndefined();
    });

    it("is needed again for another name, and can't be dropped", async () => {
      await deployPassword("1");
      updates();
      await expect(
        deployPassword("1", { AdminUsername: "web" }),
      ).rejects.toThrow("only change AdminUsername together");
      await expect(deploy({ AdminUsername: "shop" })).rejects.toThrow(
        "would keep its password",
      );
      expect(updates()).toEqual([]);
    });

    it("gets another key for its secret", async () => {
      const config = { ManageAdminPassword: true };
      await deploy({ ...config, AdminPasswordSecretKmsKeyId: "key-1" });
      updates();
      await deploy({ ...config, AdminPasswordSecretKmsKeyId: "key-2" });
      expect(updates()).toEqual([
        {
          namespaceName: "shop",
          manageAdminPassword: true,
          adminPasswordSecretKmsKeyId: "key-2",
        },
      ]);
      await expect(deploy(config)).rejects.toThrow(
        "keep the value of AdminPasswordSecretKmsKeyId",
      );
    });
  });

  it("doesn't take over, change or delete a namespace that has the name", async () => {
    namespace = { namespaceId: "ns-0", status: "AVAILABLE" };
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(fake.writes).toEqual([]);
  });

  it("refuses to replace a namespace or to stop setting a value", async () => {
    const config = {
      KmsKeyId: "key-1",
      DefaultIamRoleArn: `${ROLE}copy`,
      IamRoles: [`${ROLE}copy`],
      LogExports: ["userlog"],
    };
    await deploy(config);
    fake.writes.length = 0;
    for (const change of [
      { NamespaceName: "web" },
      { DbName: "web" },
      { RedshiftIdcApplicationArn: "arn:aws:redshift:us-east-1:1:app" },
    ]) {
      await expect(deploy({ ...config, ...change })).rejects.toThrow(
        "would lose its data",
      );
    }
    for (const name of ["KmsKeyId", "LogExports"]) {
      await expect(deploy({ ...config, [name]: undefined })).rejects.toThrow(
        `would keep the value of ${name}`,
      );
    }
    await expect(
      deploy({ KmsKeyId: "key-1", LogExports: ["userlog"] }),
    ).rejects.toThrow("would keep the value of DefaultIamRoleArn");
    expect(fake.writes).toEqual([]);
  });

  it.each([
    [{ FinalSnapshotName: undefined }, "Set either FinalSnapshotName"],
    [{ SkipFinalSnapshot: true }, "Set either FinalSnapshotName"],
    [
      {
        FinalSnapshotName: undefined,
        SkipFinalSnapshot: true,
        FinalSnapshotRetentionPeriod: 7,
      },
      "needs FinalSnapshotName",
    ],
    [{ IamRoles: [`${ROLE}a`] }, "DefaultIamRoleArn and IamRoles together"],
    [{ AdminPasswordSecretKmsKeyId: "a" }, "needs ManageAdminPassword"],
    [{ KmsKeyId: "alias/data" }, "not an alias"],
    [{ NamespaceName: "Shop" }, "lowercase"],
  ])("refuses %j", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(fake.writes).toEqual([]);
  });

  describe("a delete", () => {
    beforeEach(async () => {
      await deploy({ FinalSnapshotRetentionPeriod: 7 });
      fake.writes.length = 0;
    });

    it("takes the final snapshot, and waits until the namespace is gone", async () => {
      await fake.destroy();
      expect(fake.writes).toEqual([
        [
          "DeleteNamespace",
          {
            namespaceName: "shop",
            finalSnapshotName: "shop-final",
            finalSnapshotRetentionPeriod: 7,
          },
        ],
      ]);
      expect(namespace).toBeUndefined();
    });

    it("loses the data only when the config says so", async () => {
      await deploy({ FinalSnapshotName: undefined, SkipFinalSnapshot: true });
      expect(fake.writes).toEqual([]);
      await fake.destroy();
      expect(fake.writes).toEqual([
        ["DeleteNamespace", { namespaceName: "shop" }],
      ]);
    });

    it("is refused when a snapshot has the name", async () => {
      snapshots = ["shop-final"];
      await expect(fake.destroy()).rejects.toThrow(
        "Set FinalSnapshotName to a new name",
      );
      expect(fake.writes).toEqual([]);
    });

    it("is refused when Redshift can't check the name", async () => {
      const answer = answers.GetSnapshot!;
      answers.GetSnapshot = () => {
        throw refusal("AccessDeniedException", 403);
      };
      await expect(fake.destroy()).rejects.toThrow("AccessDenied");
      answers.GetSnapshot = answer;
      expect(fake.writes).toEqual([]);
    });

    it("is refused for a namespace that was created again", async () => {
      namespace!.namespaceId = "ns-2";
      await expect(deploy({ LogExports: ["userlog"] })).rejects.toThrow(
        "isn't the one",
      );
      await expect(fake.destroy()).rejects.toThrow("isn't the one");
      expect(fake.writes).toEqual([]);
    });

    it("says what to do while a workgroup uses the namespace", async () => {
      errors = [refusal("ConflictException", 400, "It has a workgroup.")];
      await expect(fake.destroy()).rejects.toThrow(
        "delete its workgroup first",
      );
      expect(namespace).toBeDefined();
    });
  });
});

describe("RedshiftServerlessWorkgroup", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof RedshiftServerlessWorkgroup>[1]
  >["config"];
  const base = { WorkgroupName: "shop", NamespaceName: "shop" };
  const declare =
    (config: object = {}) =>
    () =>
      void new RedshiftServerlessWorkgroup("compute", {
        config: { ...base, ...config } as Config,
      });
  const deploy = (config?: object) => fake.deploy(declare(config));
  const updates = () =>
    fake.writes
      .splice(0)
      .map(([, { workgroupName: _name, ...input }]) => input);
  const subnets = (...names: string[]) => names.map((name) => `subnet-${name}`);

  it("creates a private workgroup, and then changes nothing", async () => {
    const config = {
      BaseCapacity: 8,
      SecurityGroupIds: ["sg-1"],
      SubnetIds: subnets("a", "b"),
      ConfigParameters: { search_path: "shop" },
      Tags: { team: "shop" },
    };
    await deploy(config);
    expect(fake.writes).toEqual([
      [
        "CreateWorkgroup",
        expect.objectContaining({
          workgroupName: "shop",
          namespaceName: "shop",
          baseCapacity: 8,
          securityGroupIds: ["sg-1"],
          subnetIds: config.SubnetIds,
          configParameters: [
            { parameterKey: "search_path", parameterValue: "shop" },
          ],
          publiclyAccessible: false,
          tags: [{ key: "team", value: "shop" }],
        }),
      ],
    ]);
    expect((await fake.record("compute")).output).toMatchObject({
      WorkgroupId: "wg-1",
      Endpoint: {
        address: "shop.redshift-serverless.amazonaws.com",
        port: 5439,
      },
    });
    fake.writes.length = 0;
    workgroup!.subnetIds.reverse();
    await fake.deployWithDrift(declare(config));
    expect(fake.writes).toEqual([]);
  });

  it("changes one setting in each request, in an order that AWS accepts", async () => {
    await deploy({
      BaseCapacity: 128,
      MaxCapacity: 256,
      SubnetIds: subnets("a", "b"),
      IpAddressType: "dualstack",
    });
    updates();
    await deploy({
      BaseCapacity: 8,
      MaxCapacity: 64,
      SubnetIds: subnets("a", "b", "c"),
      IpAddressType: "ipv4",
      EnhancedVpcRouting: true,
      Port: 5440,
      TrackName: "trailing",
    });
    expect(updates()).toEqual([
      { baseCapacity: 8 },
      { maxCapacity: 64 },
      { ipAddressType: "ipv4" },
      { subnetIds: subnets("a", "b", "c") },
      { enhancedVpcRouting: true },
      { port: 5440 },
      { trackName: "trailing" },
    ]);

    await deploy({
      BaseCapacity: 128,
      MaxCapacity: 512,
      SubnetIds: subnets("a", "b"),
      IpAddressType: "dualstack",
      EnhancedVpcRouting: false,
      TrackName: "trailing",
    });
    expect(updates()).toEqual([
      { maxCapacity: 512 },
      { baseCapacity: 128 },
      { enhancedVpcRouting: false },
      { subnetIds: subnets("a", "b") },
      { ipAddressType: "dualstack" },
      { port: 5439 },
    ]);
  });

  it("makes a workgroup private again that someone else opened", async () => {
    await deploy();
    updates();
    workgroup!.publiclyAccessible = true;
    await fake.deployWithDrift(declare());
    expect(updates()).toEqual([{ publiclyAccessible: false }]);
  });

  it("counts a track that AWS moves to later as set", async () => {
    await deploy();
    updates();
    workgroup!.pendingTrackName = "trailing";
    await fake.deployWithDrift(declare({ TrackName: "trailing" }));
    expect(updates()).toEqual([]);
  });

  it("keeps the parameters that config doesn't set", async () => {
    await deploy();
    updates();
    await deploy({ ConfigParameters: { search_path: "shop" } });
    expect(updates()).toEqual([
      {
        configParameters: [
          { parameterKey: "datestyle", parameterValue: "ISO, MDY" },
          { parameterKey: "max_query_execution_time", parameterValue: "14400" },
          { parameterKey: "search_path", parameterValue: "shop" },
        ],
      },
    ]);
    // AWS doesn't take both in one request.
    const both = { search_path: "shop", wlm_json_configuration: "[]" };
    await deploy({ ConfigParameters: both });
    expect(updates()).toEqual([
      {
        configParameters: [
          { parameterKey: "datestyle", parameterValue: "ISO, MDY" },
          { parameterKey: "search_path", parameterValue: "shop" },
          { parameterKey: "wlm_json_configuration", parameterValue: "[]" },
        ],
      },
    ]);
    await expect(
      deploy({ ConfigParameters: { search_path: "shop" } }),
    ).rejects.toThrow("ConfigParameters.wlm_json_configuration");
  });

  it("refuses to replace a workgroup or to stop setting a value", async () => {
    await deploy({ BaseCapacity: 8 });
    updates();
    for (const change of [{ WorkgroupName: "web" }, { NamespaceName: "web" }]) {
      await expect(deploy({ BaseCapacity: 8, ...change })).rejects.toThrow(
        "Cannot replace an untested resource",
      );
    }
    await expect(deploy()).rejects.toThrow("would keep the value of BaseCap");
    expect(updates()).toEqual([]);
  });

  it.each([
    [{ BaseCapacity: 12 }, "a multiple of 8"],
    [{ BaseCapacity: 520 }, "a multiple of 8"],
    [{ BaseCapacity: 64, MaxCapacity: 32 }, "MaxCapacity must not be less"],
    [{ Port: 5432 + 100 }, "Expected a port"],
    [
      {
        ConfigParameters: {
          wlm_json_configuration: "[]",
          max_query_execution_time: "60",
        },
      },
      "can't have wlm_json_configuration together",
    ],
  ])("refuses %j", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(fake.writes).toEqual([]);
  });

  it("doesn't take over, change or delete a workgroup that has the name", async () => {
    workgroup = { workgroupId: "wg-0", status: "AVAILABLE" };
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(fake.writes).toEqual([]);
  });

  it("deletes only the workgroup that deploy created", async () => {
    await deploy();
    updates();
    workgroup!.workgroupId = "wg-2";
    await expect(deploy({ BaseCapacity: 8 })).rejects.toThrow("isn't the one");
    await expect(fake.destroy()).rejects.toThrow("isn't the one");
    expect(fake.writes).toEqual([]);

    workgroup!.workgroupId = "wg-1";
    await fake.destroy();
    expect(fake.calls()).toEqual(["DeleteWorkgroup"]);
    expect(workgroup).toBeUndefined();
  });
});
