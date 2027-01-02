import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  AmazonRoute53CidrCollection,
  AmazonRoute53DNSSEC,
  AmazonRoute53KeySigningKey,
} from "src/resources/route53";
import { awsError, fakeDeploys } from "./fake-aws-deploy";

const require = createRequire(import.meta.url);
const { Route53Client } = createRequire(
  require.resolve("@notation/blueprints-aws-route53"),
)("@aws-sdk/client-route-53");

const ZONE = "Z0123456789ABC";
const KMS = "arn:aws:kms:us-east-1:123456789012:key/one";

type Key = {
  Name: string;
  KmsArn: string;
  Status: string;
  StatusMessage?: string;
  DSRecord: string;
};

let keys: Key[];
let signing: { ServeSignature: string; StatusMessage?: string };
/** Whether the parent zone has a DS record. */
let trusted: boolean;
/** How often the next change is pending. */
let pending: number;
let collections: { Id: string; Name: string; Arn: string }[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const change = () => {
  pending = 2;
  return { ChangeInfo: { Id: "/change/C1", Status: "PENDING" } };
};
const keyOf = ({ HostedZoneId, Name }: any) => {
  expect(HostedZoneId).toBe(ZONE);
  const key = keys.find((entry) => entry.Name === Name);
  if (!key) throw awsError("NoSuchKeySigningKey", "", 404);
  return key;
};

beforeEach(() => {
  keys = [];
  signing = { ServeSignature: "NOT_SIGNING" };
  trusted = false;
  pending = 0;
  collections = [];
  failures = {};
  fake = fakeDeploys(
    Route53Client,
    [
      AmazonRoute53CidrCollection,
      AmazonRoute53DNSSEC,
      AmazonRoute53KeySigningKey,
    ],
    {
      GetDNSSEC: () => ({ Status: signing, KeySigningKeys: keys }),
      GetChange({ Id }) {
        expect(Id).toBe("C1");
        return {
          ChangeInfo: { Id, Status: pending-- > 0 ? "PENDING" : "INSYNC" },
        };
      },
      CreateKeySigningKey({ Name, Status, KeyManagementServiceArn: KmsArn }) {
        failing("CreateKeySigningKey");
        if (keys.some((key) => key.Name === Name || key.KmsArn === KmsArn)) {
          throw awsError("KeySigningKeyAlreadyExists", "Already exists", 409);
        }
        keys.push({ Name, Status, KmsArn, DSRecord: `1 13 2 ${Name}` });
        return change();
      },
      ActivateKeySigningKey(input) {
        keyOf(input).Status = "ACTIVE";
        return change();
      },
      DeactivateKeySigningKey(input) {
        const key = keyOf(input);
        if (trusted) throw awsError("KeySigningKeyInParentDSRecord");
        const active = keys.filter(({ Status }) => Status === "ACTIVE");
        if (signing.ServeSignature === "SIGNING" && active.length === 1) {
          throw awsError("KeySigningKeyInUse");
        }
        key.Status = "INACTIVE";
        return change();
      },
      DeleteKeySigningKey(input) {
        const key = keyOf(input);
        if (key.Status === "ACTIVE") {
          throw awsError("InvalidKeySigningKeyStatus");
        }
        keys = keys.filter((entry) => entry !== key);
        return change();
      },
      EnableHostedZoneDNSSEC() {
        failing("EnableHostedZoneDNSSEC");
        if (!keys.some(({ Status }) => Status === "ACTIVE")) {
          throw awsError("KeySigningKeyWithActiveStatusNotFound");
        }
        signing = { ServeSignature: "SIGNING" };
        return change();
      },
      DisableHostedZoneDNSSEC() {
        if (trusted) throw awsError("KeySigningKeyInParentDSRecord");
        signing = { ServeSignature: "NOT_SIGNING" };
        return change();
      },
      // Each page has one collection.
      ListCidrCollections({ NextToken = "0" }) {
        const next = Number(NextToken) + 1;
        return {
          CidrCollections: collections.slice(next - 1, next),
          NextToken: next < collections.length ? String(next) : undefined,
        };
      },
      CreateCidrCollection({ Name }) {
        failing("CreateCidrCollection");
        const Collection = { Id: `id-${Name}`, Name, Arn: `arn:${Name}` };
        collections.push(Collection);
        return { Collection };
      },
      DeleteCidrCollection({ Id }) {
        failing("DeleteCidrCollection");
        if (!collections.some((entry) => entry.Id === Id)) {
          throw awsError("NoSuchCidrCollectionException", "", 404);
        }
        collections = collections.filter((entry) => entry.Id !== Id);
      },
    },
  );
});

afterEach(() => fake.restore());

type Status = "ACTIVE" | "INACTIVE";
type Signing = "SIGNING" | "NOT_SIGNING";
const key = (config: object = {}) =>
  new AmazonRoute53KeySigningKey("key", {
    config: { HostedZoneId: ZONE, Name: "main", KmsArn: KMS, ...config },
  });
const deployKey = (config?: { Status?: Status; KmsArn?: string }) =>
  fake.deploy(() => key(config));
const deployBoth = (ServeSignature?: Signing) =>
  fake.deploy(() => {
    new AmazonRoute53DNSSEC("signing", {
      config: {
        HostedZoneId: key().outputRef("HostedZoneId"),
        ServeSignature,
      },
    });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("signs a zone with a new key, and turns both off in order", async () => {
  await deployBoth();
  expect(calls()).toEqual(["CreateKeySigningKey", "EnableHostedZoneDNSSEC"]);
  await deployBoth();
  expect(calls()).toEqual([]);

  // Neither a destroy nor an orphan can turn the signing off.
  await expect(fake.destroy()).rejects.toThrow("Remove the DS record");
  await expect(deployKey()).rejects.toThrow("makes the domain unreachable");
  expect(signing.ServeSignature).toBe("SIGNING");
  expect(calls()).toEqual([]);

  trusted = true;
  await expect(deployBoth("NOT_SIGNING")).rejects.toThrow(
    "Remove the DS record",
  );
  expect(signing.ServeSignature).toBe("SIGNING");
  trusted = false;
  await deployBoth("NOT_SIGNING");
  expect(signing.ServeSignature).toBe("NOT_SIGNING");
  calls();

  await fake.destroy();
  expect(keys).toEqual([]);
  expect(calls()).toEqual(["DeactivateKeySigningKey", "DeleteKeySigningKey"]);
});

it("turns the signing on again that someone turned off", async () => {
  await deployBoth();
  signing = { ServeSignature: "NOT_SIGNING" };
  await deployBoth();
  expect(signing.ServeSignature).toBe("SIGNING");
});

it("finishes signing that an earlier deploy turned on", async () => {
  failures.EnableHostedZoneDNSSEC = [awsError("InvalidInput", "broken")];
  await expect(deployBoth()).rejects.toThrow("broken");
  signing = { ServeSignature: "SIGNING" };
  calls();
  await deployBoth();
  expect(calls()).toEqual([]);
});

it("says what signing needs", async () => {
  const sign = (ServeSignature?: Signing) =>
    fake.deploy(
      () =>
        new AmazonRoute53DNSSEC("signing", {
          config: { HostedZoneId: ZONE, ServeSignature },
        }),
    );
  await expect(sign()).rejects.toThrow("Declare an AmazonRoute53KeySigningKey");
  signing = { ServeSignature: "SIGNING" };
  await expect(sign("NOT_SIGNING")).rejects.toThrow("someone else turned on");
  expect(signing.ServeSignature).toBe("SIGNING");
  await sign();
  signing = { ServeSignature: "INTERNAL_FAILURE", StatusMessage: "KMS denies" };
  await expect(sign()).rejects.toThrow("KMS denies");
  // Signing that is broken can still be turned off.
  await sign("NOT_SIGNING");
  expect(signing.ServeSignature).toBe("NOT_SIGNING");
});

it("changes the status of a key and waits for the change", async () => {
  await deployKey({ Status: "INACTIVE" });
  await deployKey({ Status: "ACTIVE" });
  await deployKey({ Status: "INACTIVE" });
  expect(keys[0]!.Status).toBe("INACTIVE");
  expect(calls()).toEqual([
    "CreateKeySigningKey",
    "ActivateKeySigningKey",
    "DeactivateKeySigningKey",
  ]);
});

it("doesn't delete or turn off a key that a zone signs with", async () => {
  await deployKey();
  signing = { ServeSignature: "SIGNING" };
  calls();
  await expect(fake.destroy()).rejects.toThrow("signs its answers");
  expect(calls()).toEqual([]);
  await expect(deployKey({ Status: "INACTIVE" })).rejects.toThrow(
    "the only active key",
  );
  trusted = true;
  await expect(deployKey({ Status: "INACTIVE" })).rejects.toThrow(
    "the parent zone trusts it",
  );
  expect(keys[0]!.Status).toBe("ACTIVE");
});

it("keeps a key whose DS record is still there", async () => {
  await deployKey();
  trusted = true;
  await expect(fake.destroy()).rejects.toThrow("Remove the DS record");
  expect(keys).toHaveLength(1);
});

it("reports a key that lost its KMS key", async () => {
  await deployKey();
  keys[0]!.Status = "ACTION_NEEDED";
  keys[0]!.StatusMessage = "KMS key is disabled";
  calls();
  await expect(deployKey()).rejects.toThrow("KMS key is disabled");
  expect(calls()).toEqual([]);
});

it.each(["ACTION_NEEDED", "INTERNAL_FAILURE"])(
  "deletes a key with %s only when the zone isn't signing",
  async (Status) => {
    await deployKey();
    keys[0]!.Status = Status;
    calls();
    // Signing that is broken can still have a DS record at the parent.
    for (const ServeSignature of ["SIGNING", "ACTION_NEEDED"]) {
      signing = { ServeSignature };
      await expect(fake.destroy()).rejects.toThrow("Remove the DS record");
    }
    expect(keys).toHaveLength(1);
    expect(calls()).toEqual([]);

    signing = { ServeSignature: "NOT_SIGNING" };
    await fake.destroy();
    expect(keys).toEqual([]);
    expect(calls()).toEqual(["DeleteKeySigningKey"]);
  },
);

it("doesn't take over a key, or replace one", async () => {
  const other = { Name: "main", KmsArn: KMS, Status: "INACTIVE", DSRecord: "" };
  keys = [other];
  await expect(deployKey()).rejects.toThrow("Refusing to take over");
  await fake.destroy().catch(() => {});
  expect(keys).toEqual([other]);
  // Another key has the same KMS key.
  keys = [{ ...other, Name: "old" }];
  await expect(deployKey()).rejects.toThrow("Each needs its own KMS key");
  expect(keys).toHaveLength(1);
});

it("refuses to change the KMS key of a key", async () => {
  await deployKey();
  await expect(deployKey({ KmsArn: `${KMS}-new` })).rejects.toThrow(
    "can't change KmsArn",
  );
  await expect(
    deployKey({ KmsArn: KMS.replace("us-east-1", "eu-west-1") }),
  ).rejects.toThrow();
  expect(calls()).toEqual(["CreateKeySigningKey"]);
});

const collect = (Name = "offices") =>
  fake.deploy(
    () => new AmazonRoute53CidrCollection("offices", { config: { Name } }),
  );

it("creates a CIDR collection once, and deletes only an empty one", async () => {
  collections = [{ Id: "id-other", Name: "other", Arn: "arn:other" }];
  await collect();
  await collect();
  expect(fake.takeWrites()).toEqual([
    [
      "CreateCidrCollection",
      { Name: "offices", CallerReference: expect.stringMatching(/^.{36}$/) },
    ],
  ]);
  await expect(collect("branches")).rejects.toThrow("can't rename");
  failures.DeleteCidrCollection = [
    awsError("CidrCollectionInUseException", "In use"),
  ];
  await expect(fake.destroy()).rejects.toThrow("still has CIDR blocks");
  await fake.destroy();
  expect(collections.map(({ Name }) => Name)).toEqual(["other"]);
});

it("doesn't take over a CIDR collection", async () => {
  collections = [{ Id: "id-offices", Name: "offices", Arn: "arn:offices" }];
  await expect(collect()).rejects.toThrow("Refusing to take over");
  collections = [];
  failures.CreateCidrCollection = [
    awsError("CidrCollectionAlreadyExistsException", "Already exists"),
  ];
  await expect(collect()).rejects.toThrow("Already exists");
  await fake.destroy();
  expect(calls()).toEqual(["CreateCidrCollection"]);
});
