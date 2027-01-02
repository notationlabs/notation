import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AmazonRoute53ReusableDelegationSet } from "src/resources/route53";
import { awsError, fakeDeploys } from "./fake-aws-deploy";

const require = createRequire(import.meta.url);
const { Route53Client } = createRequire(
  require.resolve("@notation/blueprints-aws-route53"),
)("@aws-sdk/client-route-53");
const ZONE = "Z0123456789ABC";

let sets: string[];
let references: string[];
let failure: Error | undefined;
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  sets = [];
  references = [];
  failure = undefined;
  const fail = () => {
    if (!failure) return;
    const error = failure;
    failure = undefined;
    throw error;
  };
  fake = fakeDeploys(Route53Client, [AmazonRoute53ReusableDelegationSet], {
    CreateReusableDelegationSet({ CallerReference }) {
      fail();
      // Route 53 remembers the reference of a deleted set.
      if (references.includes(CallerReference)) {
        throw awsError("DelegationSetAlreadyCreated");
      }
      references.push(CallerReference);
      sets.push(`N${references.length}`);
      const Id = `/delegationset/N${references.length}`;
      return { DelegationSet: { Id, NameServers: [] } };
    },
    GetReusableDelegationSet({ Id }) {
      if (!sets.includes(Id)) throw awsError("NoSuchDelegationSet");
      return { DelegationSet: { Id, NameServers: ["ns-2", "ns-1"] } };
    },
    DeleteReusableDelegationSet({ Id }) {
      fail();
      sets = sets.filter((entry) => entry !== Id);
    },
  });
});

afterEach(() => fake.restore());

const deploy = (config: { HostedZoneId?: string } = {}) =>
  fake.deploy(
    () => new AmazonRoute53ReusableDelegationSet("servers", { config }),
  );

it("creates a set again after someone deleted it", async () => {
  await deploy();
  const [record] = await fake.runtime.state.values();
  expect(record!.output).toEqual({ Id: "N1", NameServers: ["ns-1", "ns-2"] });
  sets = [];
  await deploy();
  expect(sets).toEqual(["N2"]);
  expect(new Set(references).size).toBe(2);
});

it("names the caller reference of a create whose answer was lost", async () => {
  failure = awsError("DelegationSetAlreadyCreated");
  await expect(deploy()).rejects.toThrow(/the caller reference [\w-]{36}/);
});

it("doesn't take over a set that someone else made from the zone", async () => {
  failure = awsError("DelegationSetAlreadyReusable", "Already reusable");
  await expect(deploy({ HostedZoneId: ZONE })).rejects.toThrow(
    "Already reusable",
  );
  await fake.destroy();
  expect(fake.takeWrites()).toHaveLength(1);
});

it("keeps a set that a zone uses", async () => {
  await deploy();
  await expect(deploy({ HostedZoneId: ZONE })).rejects.toThrow(
    "Replacing this reusable delegation set",
  );
  failure = awsError("DelegationSetInUse");
  await expect(fake.destroy()).rejects.toThrow("still uses the name servers");
  expect(sets).toEqual(["N1"]);
  await fake.destroy();
  expect(sets).toEqual([]);
});
