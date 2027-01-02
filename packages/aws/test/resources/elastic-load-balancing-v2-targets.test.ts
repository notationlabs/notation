import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ElasticLoadBalancingV2TargetRegistration as Target,
  ElasticLoadBalancingV2TrustStore as TrustStore,
  ElasticLoadBalancingV2TrustStoreRevocation as Revocation,
} from "src/resources/elastic-load-balancing-v2";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Entry = Record<string, any>;

let aws: ReturnType<typeof fakeDeploys>;
/** The reason of each registered target, by ID and port. */
let targets: Map<string, string>;
let stores: Entry[];
let revocations: Entry[];
/** How many reads find a target that finishes its requests. */
let draining: number;
/** How many reads find a trust store that AWS still makes. */
let creating: number;
let failures: Record<string, Error[]>;
let lost: Set<string>;

const ARN = "arn:group";
const GROUP_PORT = 80;
const place = ({ Id, Port = GROUP_PORT }: Entry) => `${Id}:${Port}`;

const answers: Record<string, (input: any) => unknown> = {
  RegisterTargets: ({ Targets: [target] }) =>
    void targets.set(place(target), "Target.NotInUse"),
  DeregisterTargets: ({ Targets: [target] }) =>
    void targets.set(place(target), "Target.DeregistrationInProgress"),
  DescribeTargetHealth({ Targets: [target] }) {
    const key = place(target);
    if (
      targets.get(key) === "Target.DeregistrationInProgress" &&
      draining-- <= 0
    ) {
      targets.delete(key);
    }
    const Reason = targets.get(key) ?? "Target.NotRegistered";
    // AWS has the same state for a target that isn't registered.
    return {
      TargetHealthDescriptions: [
        { Target: target, TargetHealth: { State: "unused", Reason } },
      ],
    };
  },

  CreateTrustStore({ Name, ...bundle }) {
    const TrustStoreArn = `arn:store/${stores.length + 1}`;
    const store = { Name, TrustStoreArn, bundle };
    stores.push(store);
    return { TrustStores: [{ Name, TrustStoreArn, Status: "CREATING" }] };
  },
  DescribeTrustStores({ TrustStoreArns }) {
    const found = stores.filter(
      (e) => !TrustStoreArns || TrustStoreArns.includes(e.TrustStoreArn),
    );
    if (TrustStoreArns && !found.length) {
      throw awsError("TrustStoreNotFoundException");
    }
    return {
      TrustStores: found.map(({ Name, TrustStoreArn }) => ({
        Name,
        TrustStoreArn,
        Status: creating-- > 0 ? "CREATING" : "ACTIVE",
      })),
    };
  },
  ModifyTrustStore({ TrustStoreArn, ...bundle }) {
    stores.find((e) => e.TrustStoreArn === TrustStoreArn)!.bundle = bundle;
  },
  DeleteTrustStore({ TrustStoreArn }) {
    stores = stores.filter((e) => e.TrustStoreArn !== TrustStoreArn);
  },
  DescribeTags: () => ({ TagDescriptions: [{ Tags: [] }] }),

  AddTrustStoreRevocations({ TrustStoreArn, RevocationContents }) {
    const RevocationId = revocations.length + 1;
    revocations.push({ TrustStoreArn, RevocationId, RevocationContents });
    return { TrustStoreRevocations: [{ TrustStoreArn, RevocationId }] };
  },
  DescribeTrustStoreRevocations({ RevocationIds: [id] }) {
    const found = revocations.find((e) => e.RevocationId === id);
    if (!found) throw awsError("RevocationIdNotFoundException");
    const { RevocationContents, ...entry } = found;
    return { TrustStoreRevocations: [entry] };
  },
  RemoveTrustStoreRevocations({ RevocationIds: [id] }) {
    revocations = revocations.filter((e) => e.RevocationId !== id);
  },
};

beforeEach(() => {
  targets = new Map();
  [stores, revocations] = [[], []];
  [draining, creating] = [0, 0];
  failures = {};
  lost = new Set();
  aws = fakeDeploys(
    sdkClient("elastic-load-balancing-v2", "ElasticLoadBalancingV2Client"),
    [Target, TrustStore, Revocation],
    Object.fromEntries(
      Object.entries(answers).map(([call, answer]) => [
        call,
        (input: any) => {
          const failure = failures[call]?.shift();
          if (failure) throw failure;
          const result = answer(input);
          if (lost.delete(call)) {
            throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
          }
          return result;
        },
      ]),
    ),
  );
});

afterEach(() => aws.restore());

const calls = () => aws.takeWrites().map(([call]) => call);

describe("target", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new Target("web", {
        config: { TargetGroupArn: ARN, Id: "10.0.0.1", ...config },
      });
    });

  it("registers one target, and waits until it has left", async () => {
    targets.set("10.0.0.1:81", "Target.NotInUse");
    await deploy({ Port: 8080, AvailabilityZone: "all" });
    expect(aws.takeWrites()).toEqual([
      [
        "RegisterTargets",
        {
          TargetGroupArn: ARN,
          Targets: [
            expect.objectContaining({
              Id: "10.0.0.1",
              Port: 8080,
              AvailabilityZone: "all",
            }),
          ],
        },
      ],
    ]);
    await deploy({ Port: 8080, AvailabilityZone: "all" });
    draining = 5;
    await aws.destroy();
    expect(calls()).toEqual(["DeregisterTargets"]);
    expect([...targets.keys()]).toEqual(["10.0.0.1:81"]);
  });

  it("works without a port, and refuses the same target with the group's port", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["RegisterTargets"]);
    await aws.destroy();
    targets.set("10.0.0.1:80", "Elb.InitialHealthChecking");
    calls();
    await expect(deploy()).rejects.toThrow(/already registered/);
    await aws.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(targets.size).toBe(1);
  });

  it("doesn't take over a target after a lost answer", async () => {
    lost.add("RegisterTargets");
    await expect(deploy()).rejects.toThrow("timeout");
    await expect(deploy()).rejects.toThrow(/can't confirm/);
    await expect(aws.destroy()).rejects.toThrow(/Cannot confirm/);
    expect(calls()).toEqual(["RegisterTargets"]);
  });

  it("registers a target again after it has left", async () => {
    await deploy();
    calls();
    targets.set("10.0.0.1:80", "Target.DeregistrationInProgress");
    draining = 4;
    await deploy();
    expect(calls()).toEqual(["RegisterTargets"]);
    expect(targets.get("10.0.0.1:80")).toBe("Target.NotInUse");
  });

  it("takes a target that AWS no longer knows for deregistered", async () => {
    await deploy();
    calls();
    failures.DescribeTargetHealth = [awsError("InvalidTargetException")];
    await aws.destroy();
    expect(calls()).toEqual([]);
  });

  it("deregisters once, even if AWS can't return the health", async () => {
    await deploy();
    calls();
    draining = 2;
    failures.DescribeTargetHealth = [
      awsError("HealthUnavailableException", "later", 500),
    ];
    await aws.destroy();
    expect(calls()).toEqual(["DeregisterTargets"]);
  });

  it("refuses to be replaced", async () => {
    await deploy();
    calls();
    await expect(deploy({ Port: 81 })).rejects.toThrow();
    await expect(deploy({ QuicServerId: "1" })).rejects.toThrow();
    expect(calls()).toEqual([]);
  });
});

describe("trust store", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      const store = new TrustStore("clients", {
        config: {
          Name: "clients",
          CaCertificatesBundleS3Bucket: "certificates",
          CaCertificatesBundleS3Key: "ca.pem",
          ...config,
        },
      });
      new Revocation("revoked", {
        config: {
          TrustStoreArn: store.outputRef("TrustStoreArn"),
          S3Bucket: "certificates",
          S3Key: "crl.pem",
        },
      });
    });

  it("waits for the store, replaces its bundle in place, and deletes both", async () => {
    creating = 2;
    await deploy();
    expect(calls()).toEqual(["CreateTrustStore", "AddTrustStoreRevocations"]);
    await deploy();
    expect(calls()).toEqual([]);
    await deploy({ CaCertificatesBundleS3ObjectVersion: "2" });
    expect(calls()).toEqual(["ModifyTrustStore"]);
    expect(stores[0]!.bundle).toMatchObject({
      CaCertificatesBundleS3Key: "ca.pem",
      CaCertificatesBundleS3ObjectVersion: "2",
    });
    await aws.destroy();
    expect(calls()).toEqual([
      "RemoveTrustStoreRevocations",
      "DeleteTrustStore",
    ]);
  });

  it("refuses a name that is taken", async () => {
    stores.push({ Name: "clients", TrustStoreArn: "arn:theirs" });
    await expect(deploy()).rejects.toThrow(/Refusing to take over/);
    await aws.destroy();
    expect(calls()).toEqual([]);
    expect(stores).toHaveLength(1);
  });
});
