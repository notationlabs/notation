import { sources } from "@notation/std/resources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FSxFileSystem,
  FSxFileSystemAlias,
  FSxVolume,
  type FSxFileSystemCreateParams,
  type FSxVolumeCreateParams,
} from "src/resources/fsx";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const FileSystemId = "fs-0123456789abcdef0";
const VolumeId = "fsvol-0123456789abcdef0";
const arn = (id: string) => `arn:aws:fsx:us-east-1:123456789012:${id}`;
const CONFIGURATIONS = {
  WINDOWS: "WindowsConfiguration",
  LUSTRE: "LustreConfiguration",
  ONTAP: "OntapConfiguration",
  OPENZFS: "OpenZFSConfiguration",
} as const;

/** The file system and the volumes in AWS. */
let fileSystem: Record<string, any> | undefined;
let volumes: Record<string, any>[];
let snapshots: { SnapshotId: string; VolumeId: string }[];
let aliases: { Name: string; Lifecycle: string }[];
/** Errors of the next calls. */
let failures: Record<string, Error[]>;
/** What the next reads show in place of the truth. */
let reads: ((live: any) => void)[];
/** What an update does to the administrative action that it starts. */
let outcome: object | undefined;
let clock: number;
let fake: ReturnType<typeof fakeDeploys>;

const missing = (name: string) => awsError(`${name}NotFound`);
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const shown = (live: any) => {
  const copy = structuredClone(live);
  reads.shift()?.(copy);
  return copy;
};
const state =
  (Lifecycle: string, more: object = {}) =>
  (live: any) =>
    Object.assign(live, { Lifecycle, ...more });
/** Merges the settings of an update, and starts its administrative action. */
function applyUpdate(live: any, name: string, input: any, action: string) {
  const { ClientRequestToken: _, ...rest } = input;
  for (const [key, value] of Object.entries(rest)) {
    if (key !== name) live[key] = value;
  }
  const {
    AddRouteTableIds = [],
    RemoveRouteTableIds = [],
    FsxAdminPassword: _password,
    SelfManagedActiveDirectoryConfiguration: directory,
    AutoImportPolicy,
    ...settings
  } = rest[name] ?? {};
  Object.assign(live[name] ?? {}, settings);
  if (AddRouteTableIds.length + RemoveRouteTableIds.length > 0) {
    live[name].RouteTableIds = [
      ...live[name].RouteTableIds,
      ...AddRouteTableIds,
    ].filter((id: string) => !RemoveRouteTableIds.includes(id));
  }
  if (directory) {
    const { Password: _secret, ...visible } = directory;
    Object.assign(live[name].SelfManagedActiveDirectoryConfiguration, visible);
  }
  if (AutoImportPolicy) {
    live[name].DataRepositoryConfiguration = { AutoImportPolicy };
  }
  if (outcome) {
    clock += 1_000;
    const entry = {
      AdministrativeActionType: action,
      RequestTime: new Date(clock),
    };
    live.AdministrativeActions = [
      { ...entry, Status: "COMPLETED", ...outcome },
      ...(live.AdministrativeActions ?? []),
    ];
    reads = [
      (copy) => (copy.AdministrativeActions = []),
      (copy) => (copy.AdministrativeActions[0].Status = "IN_PROGRESS"),
    ];
  }
}
const tagged = (ResourceARN: string) =>
  [fileSystem, ...volumes].find((entry) => entry?.ResourceARN === ResourceARN)!;

beforeEach(() => {
  fileSystem = undefined;
  volumes = [];
  snapshots = [];
  aliases = [];
  failures = {};
  reads = [];
  outcome = {};
  clock = 1_000_000;
  vi.stubEnv("MASTER_PASSWORD", "hunter2-first");
  const createFileSystem = (input: any) => {
    const type = (input.FileSystemType ??
      "WINDOWS") as keyof typeof CONFIGURATIONS;
    const {
      ClientRequestToken: _,
      [CONFIGURATIONS[type]]: own,
      ...rest
    } = input;
    const { FsxAdminPassword: _password, ...settings } = own ?? {};
    const directory = settings.SelfManagedActiveDirectoryConfiguration;
    if (directory) delete directory.Password;
    fileSystem = {
      ...rest,
      FileSystemId,
      FileSystemType: type,
      ResourceARN: arn(`file-system/${FileSystemId}`),
      DNSName: `${FileSystemId}.example.com`,
      Lifecycle: "AVAILABLE",
      // AWS fills in what the config leaves out.
      StorageType: input.StorageType ?? "SSD",
      [CONFIGURATIONS[type]]: {
        AutomaticBackupRetentionDays: 30,
        RouteTableIds: [],
        ...settings,
        ...(type === "OPENZFS" && { RootVolumeId: "fsvol-root" }),
      },
    };
    reads = [state("CREATING")];
    failing("CreateFileSystem");
    return { FileSystem: fileSystem };
  };
  const createVolume = (input: any) => {
    const { ClientRequestToken: _, ...rest } = input;
    const volume = {
      VolumeType: "ONTAP",
      ...rest,
      VolumeId,
      FileSystemId,
      ResourceARN: arn(`volume/${VolumeId}`),
      Lifecycle: "CREATED",
    };
    volumes.push(volume);
    reads = [state("PENDING")];
    return { Volume: volume };
  };
  fake = fakeDeploys(
    sdkClient("fsx", "FSxClient"),
    [FSxFileSystem, FSxVolume, FSxFileSystemAlias],
    {
      CreateFileSystem: createFileSystem,
      CreateFileSystemFromBackup: createFileSystem,
      DescribeFileSystems() {
        if (!fileSystem) throw missing("FileSystem");
        return { FileSystems: [shown(fileSystem)] };
      },
      UpdateFileSystem(input) {
        failing("UpdateFileSystem");
        applyUpdate(
          fileSystem,
          CONFIGURATIONS[
            fileSystem!.FileSystemType as keyof typeof CONFIGURATIONS
          ],
          input,
          "FILE_SYSTEM_UPDATE",
        );
      },
      DeleteFileSystem() {
        failing("DeleteFileSystem");
        reads = [
          (live) => {
            live.Lifecycle = "DELETING";
            fileSystem = undefined;
          },
        ];
      },
      CreateVolume: createVolume,
      CreateVolumeFromBackup: createVolume,
      DescribeVolumes({ VolumeIds, NextToken }) {
        if (!VolumeIds) {
          // Each page of the list has one volume.
          const index = Number(NextToken ?? 0);
          return {
            Volumes: volumes.slice(index, index + 1),
            NextToken:
              index + 1 < volumes.length ? String(index + 1) : undefined,
          };
        }
        const found = volumes.find((entry) => entry.VolumeId === VolumeIds[0]);
        if (!found) throw missing("Volume");
        return { Volumes: [shown(found)] };
      },
      DescribeSnapshots: ({ Filters }) => ({
        Snapshots: snapshots.filter(
          (entry) => entry.VolumeId === Filters[0].Values[0],
        ),
      }),
      UpdateVolume(input) {
        const volume = volumes.find((v) => v.VolumeId === input.VolumeId)!;
        applyUpdate(
          volume,
          CONFIGURATIONS[volume.VolumeType as keyof typeof CONFIGURATIONS],
          input,
          "VOLUME_UPDATE",
        );
      },
      DeleteVolume(input) {
        failing("DeleteVolume");
        reads = [
          (live) => {
            live.Lifecycle = "DELETING";
            volumes = volumes.filter((v) => v.VolumeId !== input.VolumeId);
          },
        ];
      },
      TagResource({ ResourceARN, Tags }) {
        const entry = tagged(ResourceARN);
        entry.Tags = [...(entry.Tags ?? []), ...Tags];
      },
      UntagResource({ ResourceARN, TagKeys }) {
        const entry = tagged(ResourceARN);
        entry.Tags = entry.Tags.filter(
          ({ Key }: any) => !TagKeys.includes(Key),
        );
      },
      DescribeFileSystemAliases() {
        const Aliases = structuredClone(aliases);
        reads.shift()?.(aliases);
        return { Aliases };
      },
      AssociateFileSystemAliases({ Aliases: [Name] }) {
        aliases.push({ Name, Lifecycle: "CREATING" });
        reads = [(live) => (live[0].Lifecycle = "AVAILABLE")];
      },
      DisassociateFileSystemAliases() {
        aliases[0]!.Lifecycle = "DELETING";
        reads = [(live) => live.splice(0)];
      },
    },
  );
  vi.stubEnv("AWS_REGION", "us-east-1");
});
afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const known = async () =>
  JSON.stringify([await fake.runtime.state.values(), fake.events]);
/** Runs `declare` with a password from another resource. */
const withPassword = (
  version: string,
  declare: (password: never) => void,
): Promise<void> =>
  fake.deploy(() => {
    const password = new sources.Env("password", {
      config: { key: "MASTER_PASSWORD", version },
    });
    declare(password.credentials.value as never);
  });

describe("FSxFileSystem", () => {
  type Config = FSxFileSystemCreateParams;
  const SubnetIds = ["subnet-00000001"];
  const openZFS: Config = {
    FileSystemType: "OPENZFS",
    SubnetIds,
    StorageCapacity: 64,
    OpenZFSConfiguration: {
      DeploymentType: "SINGLE_AZ_1",
      ThroughputCapacity: 64,
      RouteTableIds: ["rtb-00000001", "rtb-00000002"],
    },
    SkipFinalBackup: false,
    Tags: { team: "shop" },
  };
  const deploy = (declared: Config) =>
    fake.deploy(() => {
      new FSxFileSystem("files", { config: declared });
    });
  const zfs = (
    settings: Partial<NonNullable<Config["OpenZFSConfiguration"]>>,
    changes: Partial<Config> = {},
  ): Config => ({
    ...openZFS,
    ...changes,
    OpenZFSConfiguration: { ...openZFS.OpenZFSConfiguration!, ...settings },
  });

  it("creates a file system, and ignores what AWS fills in", async () => {
    await deploy(openZFS);
    const [[call, input]] = fake.takeWrites() as [[string, any]];
    expect(call).toBe("CreateFileSystem");
    expect(input).toMatchObject({
      FileSystemType: "OPENZFS",
      OpenZFSConfiguration: openZFS.OpenZFSConfiguration,
      Tags: [{ Key: "team", Value: "shop" }],
    });
    expect(input).not.toHaveProperty("SkipFinalBackup");
    fileSystem!.OpenZFSConfiguration.RouteTableIds.reverse();
    await deploy(openZFS);
    expect(calls()).toEqual([]);
    const [record] = await fake.runtime.state.values();
    expect(record!.output).toMatchObject({
      FileSystemId,
      RootVolumeId: "fsvol-root",
    });
  });

  it("updates only what differs, and waits for AWS", async () => {
    await deploy(openZFS);
    fake.takeWrites();
    const next = zfs(
      {
        ThroughputCapacity: 128,
        RouteTableIds: ["rtb-00000002", "rtb-00000003"],
      },
      { StorageCapacity: 128, Tags: { owner: "me" } },
    );
    await deploy(next);
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateFileSystem",
        {
          FileSystemId,
          ClientRequestToken: expect.any(String),
          StorageCapacity: 128,
          OpenZFSConfiguration: {
            ThroughputCapacity: 128,
            AddRouteTableIds: ["rtb-00000003"],
            RemoveRouteTableIds: ["rtb-00000001"],
          },
        },
      ],
      ["UntagResource", expect.anything()],
      ["TagResource", expect.anything()],
    ]);
    await deploy(next);
    expect(calls()).toEqual([]);

    fileSystem!.OpenZFSConfiguration.ThroughputCapacity = 64;
    await deploy(next);
    expect(calls()).toEqual(["UpdateFileSystem"]);
  });

  it("reports an update that AWS accepts and then fails", async () => {
    await deploy(openZFS);
    outcome = {
      Status: "FAILED",
      FailureDetails: { Message: "No capacity." },
    };
    await expect(deploy(zfs({ ThroughputCapacity: 128 }))).rejects.toThrow(
      "No capacity.",
    );
  });

  it.each([
    [{ StorageCapacity: 32 }, "from 64 to 32 GiB"],
    [{ StorageCapacity: undefined }, "StorageCapacity"],
    [{ SubnetIds: ["subnet-00000002"] }, "Cannot replace an untested resource"],
    [{ KmsKeyId: "key-1" }, "Cannot replace an untested resource"],
    [
      zfs({ DeploymentType: "SINGLE_AZ_2" }),
      "can't change OpenZFSConfiguration.DeploymentType",
    ],
    [
      zfs({ RootVolumeConfiguration: { ReadOnly: true } }),
      "can't change OpenZFSConfiguration.RootVolumeConfiguration",
    ],
    [zfs({ RouteTableIds: undefined }), "leaves out"],
  ])("refuses %j, which could cost files", async (change, message) => {
    await deploy(openZFS);
    fake.takeWrites();
    await expect(
      deploy({ ...openZFS, ...(change as Partial<Config>) }),
    ).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("never shrinks a file system that someone made larger", async () => {
    await deploy(openZFS);
    fake.takeWrites();
    fileSystem!.StorageCapacity = 256;
    await expect(deploy(openZFS)).rejects.toThrow("from 256 to 64 GiB");
    expect(calls()).toEqual([]);
  });

  describe("automatic backups", () => {
    const keep = (
      AutomaticBackupRetentionDays?: number,
      DeleteOlderBackups?: boolean,
    ) =>
      zfs(
        { AutomaticBackupRetentionDays },
        DeleteOlderBackups === undefined ? {} : { DeleteOlderBackups },
      );
    const sent = () =>
      fake
        .takeWrites()
        .map(([call, input]: any) => [
          call,
          input.OpenZFSConfiguration.AutomaticBackupRetentionDays,
        ]);

    it.each([0, 7])("refuses to go from 30 to %i days", async (days) => {
      await deploy(keep(30));
      fake.takeWrites();
      const message = `from 30 to ${days} days`;
      await expect(deploy(keep(days))).rejects.toThrow(message);
      await expect(deploy(keep(days, false))).rejects.toThrow(message);
      expect(calls()).toEqual([]);
    });

    it.each(["WINDOWS", "LUSTRE", "ONTAP"] as const)(
      "refuses a shorter time for %s",
      async (FileSystemType) => {
        const typed = (AutomaticBackupRetentionDays: number): Config => ({
          FileSystemType,
          SubnetIds,
          StorageCapacity: 1_200,
          [CONFIGURATIONS[FileSystemType]]: {
            ...(FileSystemType === "ONTAP" && {
              DeploymentType: "SINGLE_AZ_1",
            }),
            ...(FileSystemType !== "LUSTRE" && { ThroughputCapacity: 128 }),
            AutomaticBackupRetentionDays,
          },
          SkipFinalBackup: true,
        });
        await deploy(typed(30));
        fake.takeWrites();
        await expect(deploy(typed(0))).rejects.toThrow("from 30 to 0 days");
        expect(calls()).toEqual([]);
      },
    );

    it("makes the time longer without a choice", async () => {
      await deploy(keep(30));
      fake.takeWrites();
      await deploy(keep(60));
      expect(sent()).toEqual([["UpdateFileSystem", 60]]);
    });

    it.each([0, 7])(
      "goes from 30 to %i days if config accepts the loss",
      async (days) => {
        await deploy(keep(30));
        fake.takeWrites();
        await deploy(keep(days, true));
        const writes = fake.takeWrites();
        expect(writes).toEqual([
          [
            "UpdateFileSystem",
            {
              FileSystemId,
              ClientRequestToken: expect.any(String),
              OpenZFSConfiguration: { AutomaticBackupRetentionDays: days },
            },
          ],
        ]);
        await deploy(keep(days));
        expect(calls()).toEqual([]);
      },
    );

    it("never sends the choice when it creates a file system", async () => {
      await deploy(keep(30, true));
      expect(fake.takeWrites()[0]![1]).not.toHaveProperty("DeleteOlderBackups");
    });

    it("refuses to undo a longer time that someone else set", async () => {
      await deploy(keep(30));
      fake.takeWrites();
      fileSystem!.OpenZFSConfiguration.AutomaticBackupRetentionDays = 60;
      await expect(deploy(keep(30))).rejects.toThrow("from 60 to 30 days");
      // Longer than the last deploy, but still shorter than in AWS.
      await expect(deploy(keep(40))).rejects.toThrow("from 60 to 40 days");
      expect(calls()).toEqual([]);
      await deploy(keep(30, true));
      expect(sent()).toEqual([["UpdateFileSystem", 30]]);
    });

    it("compares a time that config never set with the one in AWS", async () => {
      await deploy(openZFS);
      fake.takeWrites();
      await expect(deploy(keep(0))).rejects.toThrow("unknown value to 0 days");
      await expect(deploy(keep(7))).rejects.toThrow("from 30 to 7 days");
      expect(calls()).toEqual([]);
      await deploy(keep(60));
      expect(sent()).toEqual([["UpdateFileSystem", 60]]);
    });
  });

  it("deletes a file system with the backup that config asks for", async () => {
    await deploy(openZFS);
    volumes = [{ VolumeId: "fsvol-root", OpenZFSConfiguration: {} }];
    fake.takeWrites();
    await fake.destroy();
    expect(fake.takeWrites()).toEqual([
      [
        "DeleteFileSystem",
        {
          FileSystemId,
          ClientRequestToken: expect.any(String),
          OpenZFSConfiguration: { SkipFinalBackup: false },
        },
      ],
    ]);
  });

  it("uses a new choice about the last backup without an update", async () => {
    await deploy(openZFS);
    await deploy({ ...openZFS, SkipFinalBackup: true });
    fake.takeWrites();
    await fake.destroy();
    expect(fake.takeWrites()[0]![1]).toMatchObject({
      OpenZFSConfiguration: { SkipFinalBackup: true },
    });
  });

  it("never deletes a file system that still has volumes", async () => {
    await deploy(openZFS);
    fake.takeWrites();
    volumes = [
      { VolumeId: "fsvol-root", OpenZFSConfiguration: {} },
      {
        VolumeId: "fsvol-orders",
        OpenZFSConfiguration: { ParentVolumeId: "fsvol-root" },
      },
    ];
    await expect(fake.destroy()).rejects.toThrow("has volumes: fsvol-orders");
    expect(calls()).toEqual([]);

    volumes = [];
    failures.DeleteFileSystem = [awsError("BadRequest", "It is in use.")];
    await expect(fake.destroy()).rejects.toThrow("It is in use.");
    expect(fileSystem).toBeDefined();
  });

  it("reports a file system that AWS couldn't create, and keeps it", async () => {
    const create = deploy(openZFS);
    await create;
    reads = [
      state("FAILED", { FailureDetails: { Message: "The subnet is full." } }),
    ];
    await expect(deploy(openZFS)).rejects.toThrow("The subnet is full.");
    reads = [state("MISCONFIGURED_UNAVAILABLE")];
    await expect(deploy(openZFS)).rejects.toThrow("can hold files");
    expect(calls()).toEqual(["CreateFileSystem"]);
  });

  it("doesn't create a second one after a lost answer", async () => {
    failures.CreateFileSystem = [awsError("InternalServerError", "", 500)];
    await expect(deploy(openZFS)).rejects.toThrow();
    expect(calls()).toEqual(["CreateFileSystem"]);
  });

  describe("ONTAP", () => {
    const ontap = (password: never, changes: Partial<Config> = {}): Config => ({
      FileSystemType: "ONTAP",
      SubnetIds,
      StorageCapacity: 1_024,
      OntapConfiguration: {
        DeploymentType: "SINGLE_AZ_1",
        ThroughputCapacity: 128,
      },
      FsxAdminPassword: password,
      SkipFinalBackup: true,
      ...changes,
    });
    const deployOntap = (version: string, changes?: Partial<Config>) =>
      withPassword(version, (password) => {
        new FSxFileSystem("files", { config: ontap(password, changes) });
      });

    it("keeps the password out of the state, and changes it", async () => {
      await deployOntap("1");
      expect(fake.takeWrites()).toEqual([
        [
          "CreateFileSystem",
          expect.objectContaining({
            OntapConfiguration: expect.objectContaining({
              FsxAdminPassword: "hunter2-first",
            }),
          }),
        ],
      ]);
      await deployOntap("1");
      expect(calls()).toEqual([]);

      // AWS doesn't say that a new password makes an administrative action.
      outcome = undefined;
      vi.stubEnv("MASTER_PASSWORD", "hunter2-second");
      await deployOntap("2");
      expect(fake.takeWrites()).toEqual([
        [
          "UpdateFileSystem",
          expect.objectContaining({
            OntapConfiguration: { FsxAdminPassword: "hunter2-second" },
          }),
        ],
      ]);
      expect(await known()).not.toContain("hunter2");
    });

    it("refuses a last backup, which AWS can't make", async () => {
      await expect(
        deployOntap("1", { SkipFinalBackup: false }),
      ).rejects.toThrow("last backup of an ONTAP file system");
      await deployOntap("1");
      volumes = [
        {
          VolumeId: "fsvol-svm",
          OntapConfiguration: { StorageVirtualMachineRoot: true },
        },
      ];
      fake.takeWrites();
      await fake.destroy();
      expect(fake.takeWrites()).toEqual([
        [
          "DeleteFileSystem",
          { FileSystemId, ClientRequestToken: expect.any(String) },
        ],
      ]);
    });

    it("refuses a password as plain text or in another place", async () => {
      await expect(deploy(ontap("hunter2-plain" as never))).rejects.toThrow(
        "FsxAdminPassword",
      );
      await expect(
        withPassword("1", (password) => {
          new FSxFileSystem("files", {
            config: { ...openZFS, Tags: { password } },
          });
        }),
      ).rejects.toThrow(/can't take a credential/);
      expect(calls()).toEqual([]);
      expect(await known()).not.toContain("hunter2");
    });
  });

  describe("WINDOWS", () => {
    const windows = (password: never, UserName = "admin"): Config => ({
      FileSystemType: "WINDOWS",
      SubnetIds,
      StorageCapacity: 32,
      WindowsConfiguration: {
        ThroughputCapacity: 32,
        SelfManagedActiveDirectoryConfiguration: {
          DomainName: "corp.example.com",
          UserName,
          DnsIps: ["10.0.0.1"],
        },
      },
      ActiveDirectoryPassword: password,
      SkipFinalBackup: false,
    });
    const deployWindows = (version: string, UserName?: string) =>
      withPassword(version, (password) => {
        new FSxFileSystem("files", { config: windows(password, UserName) });
      });

    it("joins your own directory, and changes its user", async () => {
      await deployWindows("1");
      const [[, created]] = fake.takeWrites() as [[string, any]];
      expect(
        created.WindowsConfiguration.SelfManagedActiveDirectoryConfiguration,
      ).toMatchObject({ UserName: "admin", Password: "hunter2-first" });
      await expect(deployWindows("1", "other")).rejects.toThrow(
        "needs a new ActiveDirectoryPassword",
      );
      vi.stubEnv("MASTER_PASSWORD", "hunter2-second");
      await deployWindows("2", "other");
      expect(fake.takeWrites()).toEqual([
        [
          "UpdateFileSystem",
          expect.objectContaining({
            WindowsConfiguration: {
              SelfManagedActiveDirectoryConfiguration: {
                UserName: "other",
                Password: "hunter2-second",
              },
            },
          }),
        ],
      ]);
      expect(await known()).not.toContain("hunter2");
    });

    it("needs the user and the password together", async () => {
      const { ActiveDirectoryPassword: _, ...config } = windows("" as never);
      await expect(deploy(config)).rejects.toThrow(
        "Set UserName and ActiveDirectoryPassword together",
      );
      expect(calls()).toEqual([]);
    });

    it("starts with the files of a backup", async () => {
      await deploy({
        FileSystemType: "WINDOWS",
        SubnetIds,
        BackupId: "backup-00000001",
        WindowsConfiguration: { ThroughputCapacity: 32 },
        SkipFinalBackup: true,
      });
      const [[call, input]] = fake.takeWrites() as [[string, any]];
      expect(call).toBe("CreateFileSystemFromBackup");
      expect(input).not.toHaveProperty("FileSystemType");
    });
  });

  it("finds the import policy of Lustre, and changes it", async () => {
    const lustre = (
      settings: Config["LustreConfiguration"],
      SkipFinalBackup = true,
    ): Config => ({
      FileSystemType: "LUSTRE",
      SubnetIds,
      StorageCapacity: 1_200,
      LustreConfiguration: settings,
      SkipFinalBackup,
    });
    await expect(
      deploy(lustre({ ImportPath: "s3://files" }, false)),
    ).rejects.toThrow("linked to S3");
    await deploy(lustre({ AutoImportPolicy: "NEW" }));
    fileSystem!.LustreConfiguration.DataRepositoryConfiguration = {
      AutoImportPolicy: "NEW",
    };
    fake.takeWrites();
    await deploy(lustre({ AutoImportPolicy: "NEW" }));
    expect(calls()).toEqual([]);
    await deploy(lustre({ AutoImportPolicy: "NONE" }));
    expect(calls()).toEqual(["UpdateFileSystem"]);
  });

  it.each([
    [{ OpenZFSConfiguration: undefined }, "needs OpenZFSConfiguration"],
    [{ LustreConfiguration: {} }, "takes no LustreConfiguration"],
  ])("refuses the settings of another type in %j", async (change, message) => {
    await expect(
      deploy({ ...openZFS, ...(change as Partial<Config>) }),
    ).rejects.toThrow(message);
  });
});

describe("FSxVolume", () => {
  type Config = FSxVolumeCreateParams;
  const ontap: Config = {
    VolumeType: "ONTAP",
    Name: "orders",
    OntapConfiguration: {
      StorageVirtualMachineId: "svm-00000001",
      JunctionPath: "/orders",
      SizeInBytes: 1_000_000,
    },
    SkipFinalBackup: false,
  };
  const openZFS: Config = {
    VolumeType: "OPENZFS",
    Name: "orders",
    OpenZFSConfiguration: {
      ParentVolumeId: "fsvol-00000001",
      StorageCapacityQuotaGiB: 10,
      UserAndGroupQuotas: [{ Type: "USER", Id: 1, StorageCapacityQuotaGiB: 5 }],
    },
    SkipFinalBackup: true,
  };
  const deploy = (declared: Config) =>
    fake.deploy(() => {
      new FSxVolume("orders", { config: declared });
    });
  const sized = (
    changes: Partial<NonNullable<Config["OntapConfiguration"]>>,
  ): Config => ({
    ...ontap,
    OntapConfiguration: { ...ontap.OntapConfiguration!, ...changes },
  });

  it("creates a volume, changes it and deletes it with a backup", async () => {
    await deploy(ontap);
    expect(calls()).toEqual(["CreateVolume"]);
    volumes[0]!.OntapConfiguration.SecurityStyle = "UNIX";
    await deploy(ontap);
    expect(calls()).toEqual([]);
    await deploy({ ...sized({ SizeInBytes: 2_000_000 }), Name: "orders2" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateVolume",
        {
          VolumeId,
          ClientRequestToken: expect.any(String),
          Name: "orders2",
          OntapConfiguration: { SizeInBytes: 2_000_000 },
        },
      ],
    ]);
    await fake.destroy();
    expect(fake.takeWrites()).toEqual([
      [
        "DeleteVolume",
        {
          VolumeId,
          ClientRequestToken: expect.any(String),
          OntapConfiguration: { SkipFinalBackup: false },
        },
      ],
    ]);
    expect(volumes).toEqual([]);
  });

  it("starts with the files of a backup", async () => {
    await deploy({ ...ontap, BackupId: "backup-00000001" });
    const [[call, input]] = fake.takeWrites() as [[string, any]];
    expect(call).toBe("CreateVolumeFromBackup");
    expect(input).not.toHaveProperty("VolumeType");
  });

  it.each([
    [sized({ SizeInBytes: 500_000 }), "from 1000000 to 500000"],
    [sized({ JunctionPath: undefined }), "JunctionPath"],
    [
      sized({ StorageVirtualMachineId: "svm-00000002" }),
      "can't change OntapConfiguration.StorageVirtualMachineId",
    ],
    [
      sized({ SnaplockConfiguration: { SnaplockType: "COMPLIANCE" } }),
      "can't change SnaplockType",
    ],
    [
      { ...ontap, BackupId: "backup-00000001" },
      "Cannot replace an untested resource",
    ],
  ])("refuses %j, which could cost files", async (change, message) => {
    await deploy(ontap);
    fake.takeWrites();
    await expect(deploy(change)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("never shrinks a volume that someone made larger", async () => {
    await deploy(ontap);
    fake.takeWrites();
    volumes[0]!.OntapConfiguration.SizeInBytes = 9_000_000;
    await expect(deploy(ontap)).rejects.toThrow("from 9000000 to 1000000");
    expect(calls()).toEqual([]);
  });

  it("changes SnapLock without its type", async () => {
    const locked = (VolumeAppendModeEnabled: boolean) =>
      sized({
        SnaplockConfiguration: {
          SnaplockType: "ENTERPRISE",
          VolumeAppendModeEnabled,
        },
      });
    await deploy(locked(false));
    fake.takeWrites();
    await deploy(locked(true));
    expect(fake.takeWrites()[0]![1].OntapConfiguration).toEqual({
      SnaplockConfiguration: { VolumeAppendModeEnabled: true },
    });
  });

  it("sends back the SnapLock settings that the config doesn't have", async () => {
    const SnaplockType = "ENTERPRISE";
    const days = (Value: number) => ({ Type: "DAYS" as const, Value });
    await deploy(
      sized({
        SnaplockConfiguration: { SnaplockType, AutocommitPeriod: days(1) },
      }),
    );
    fake.takeWrites();
    const RetentionPeriod = {
      DefaultRetention: days(30),
      MinimumRetention: days(10),
      MaximumRetention: days(90),
    };
    Object.assign(volumes[0]!.OntapConfiguration.SnaplockConfiguration, {
      RetentionPeriod,
      AuditLogVolume: false,
      PrivilegedDelete: "PERMANENTLY_DISABLED",
    });
    await deploy(
      sized({
        SnaplockConfiguration: { SnaplockType, AutocommitPeriod: days(2) },
      }),
    );
    expect(fake.takeWrites()[0]![1].OntapConfiguration).toEqual({
      SnaplockConfiguration: { AutocommitPeriod: days(2), RetentionPeriod },
    });
  });

  it("leaves the quotas of others, and refuses to remove its own", async () => {
    await deploy(openZFS);
    fake.takeWrites();
    volumes[0]!.OpenZFSConfiguration.UserAndGroupQuotas.push({
      Type: "GROUP",
      Id: 0,
      StorageCapacityQuotaGiB: 0,
    });
    await deploy(openZFS);
    expect(calls()).toEqual([]);
    await expect(
      deploy({
        ...openZFS,
        OpenZFSConfiguration: {
          ...openZFS.OpenZFSConfiguration!,
          UserAndGroupQuotas: [],
        },
      }),
    ).rejects.toThrow("USER 1");
  });

  it("never deletes an OpenZFS volume with data below it", async () => {
    await deploy(openZFS);
    fake.takeWrites();
    volumes.unshift({
      VolumeId: "fsvol-child",
      OpenZFSConfiguration: { ParentVolumeId: VolumeId },
    });
    snapshots = [{ SnapshotId: "fsvolsnap-1", VolumeId }];
    await expect(fake.destroy()).rejects.toThrow("fsvol-child, fsvolsnap-1");
    volumes.shift();
    await expect(fake.destroy()).rejects.toThrow("snapshots: fsvolsnap-1");
    expect(calls()).toEqual([]);
    snapshots = [];
    await fake.destroy();
    expect(fake.takeWrites()).toEqual([
      ["DeleteVolume", { VolumeId, ClientRequestToken: expect.any(String) }],
    ]);
  });

  it("asks for a choice that AWS can keep", async () => {
    await expect(
      deploy({ ...openZFS, SkipFinalBackup: false }),
    ).rejects.toThrow("last backup of an OpenZFS volume");
    const { SkipFinalBackup: _, ...rest } = ontap;
    await expect(deploy(rest as Config)).rejects.toThrow("SkipFinalBackup");
    expect(calls()).toEqual([]);
  });

  it("says why AWS keeps a volume", async () => {
    await deploy(ontap);
    failures.DeleteVolume = [awsError("BadRequest", "It retains files.")];
    await expect(fake.destroy()).rejects.toThrow("It retains files.");
    expect(volumes).toHaveLength(1);
  });
});

describe("FSxFileSystemAlias", () => {
  const Name = "files.corp.example.com";
  const deploy = (name = Name) =>
    fake.deploy(() => {
      new FSxFileSystemAlias("alias", { config: { FileSystemId, Name: name } });
    });

  it("adds a name, waits for it and removes it", async () => {
    await deploy();
    expect(aliases).toEqual([{ Name, Lifecycle: "AVAILABLE" }]);
    await deploy();
    expect(calls()).toEqual(["AssociateFileSystemAliases"]);
    await fake.destroy();
    expect(aliases).toEqual([]);
    expect(calls()).toEqual(["DisassociateFileSystemAliases"]);
  });

  it("never takes over or removes the name of someone else", async () => {
    aliases = [{ Name, Lifecycle: "AVAILABLE" }];
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("reports a name that AWS couldn't add or remove", async () => {
    await deploy();
    aliases[0]!.Lifecycle = "CREATE_FAILED";
    await expect(deploy()).rejects.toThrow("CREATE_FAILED");
    aliases[0]!.Lifecycle = "AVAILABLE";
    await expect(deploy("Files.corp.example.com")).rejects.toThrow("lowercase");
    fake.takeWrites();
    await fake.destroy();
    expect(calls()).toEqual(["DisassociateFileSystemAliases"]);
  });

  it("succeeds when the name is already gone", async () => {
    await deploy();
    aliases = [];
    fake.takeWrites();
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});
