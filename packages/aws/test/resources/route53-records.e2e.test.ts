import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import {
  AmazonRoute53CidrCollection,
  AmazonRoute53HostedZone,
  AmazonRoute53ResourceRecordSet,
  AmazonRoute53ReusableDelegationSet,
  Route53TrafficPolicyVersion,
} from "src/resources/route53";
import { amazonRoute53Client } from "src/resources/route53/client";
import { describeE2e, runPrefix } from "../e2e";
import { TrafficPolicy, trafficPolicyDocument } from "../route53";
import { patiently } from "../settle";
import { expectConflict } from "./conflict";
import { example as recordSetExample } from "./amazon-route53-resource-record-set.example";

const domain = `${runPrefix}-dns.test`;

/** Values that each force a replacement when a deploy changes them. */
const original = {
  zone: domain,
  record: `wildcard.${domain}`,
  collection: runPrefix,
  setFromZone: false,
  address: "192.0.2.2",
};

/** Declares a zone with a record set for each routing policy, and the rest. */
function declare(values: typeof original) {
  const other = new AmazonRoute53HostedZone("other-zone", {
    config: { Name: `other-${domain}` },
  });
  const nameServers = new AmazonRoute53ReusableDelegationSet("name-servers", {
    config: values.setFromZone ? { HostedZoneId: other.outputRef("Id") } : {},
  });
  const zone = new AmazonRoute53HostedZone("zone", {
    config: {
      Name: values.zone,
      DelegationSetId: nameServers.outputRef("Id"),
    },
  });
  const collection = new AmazonRoute53CidrCollection("collection", {
    config: { Name: values.collection },
  });
  const policy = new TrafficPolicy("policy", { config: { Name: runPrefix } });
  new Route53TrafficPolicyVersion("version", {
    config: {
      Id: policy.outputRef("Id"),
      Document: trafficPolicyDocument(values.address),
    },
  });

  const HostedZoneId = zone.outputRef("Id");
  const ResourceRecords = [{ Value: "192.0.2.10" }];
  const answer = { Type: "A" as const, TTL: 60, ResourceRecords };
  const record = (
    id: string,
    config: Omit<
      ConstructorParameters<
        typeof AmazonRoute53ResourceRecordSet
      >[1]["config"] & {},
      "HostedZoneId"
    >,
  ) =>
    new AmazonRoute53ResourceRecordSet(id, {
      config: { HostedZoneId, ...config } as never,
    });
  record("text", {
    Name: `*.${domain}`,
    Type: "TXT",
    TTL: 60,
    ResourceRecords: [{ Value: '"b a"' }, { Value: '"a;b"' }],
  });
  record("plain", { Name: values.record, ...answer });
  for (const SetIdentifier of ["one", "two"]) {
    const Name = `weighted.${domain}`;
    record(`weighted-${SetIdentifier}`, {
      Name,
      SetIdentifier,
      Weight: SetIdentifier === "one" ? 0 : 255,
      ...answer,
    });
  }
  const policies = {
    latency: { Region: "eu-west-2" },
    failover: { Failover: "SECONDARY" },
    multivalue: { MultiValueAnswer: true },
    country: { GeoLocation: { CountryCode: "US", SubdivisionCode: "CA" } },
    anywhere: { GeoLocation: { CountryCode: "*" } },
    region: { GeoProximityLocation: { AWSRegion: "eu-west-2", Bias: 0 } },
    place: {
      GeoProximityLocation: {
        Coordinates: { Latitude: "51.50", Longitude: "-0.12" },
        Bias: -10,
      },
    },
    address: {
      CidrRoutingConfig: {
        CollectionId: collection.outputRef("Id"),
        LocationName: "*",
      },
    },
  } as const;
  for (const [name, routing] of Object.entries(policies)) {
    record(name, {
      Name: `${name}.${domain}`,
      SetIdentifier: "one",
      ...answer,
      ...(routing as object),
    });
  }
  record("alias", {
    Name: domain,
    Type: "A",
    AliasTarget: {
      HostedZoneId: HostedZoneId as never,
      // Route 53 returns it in lowercase with a dot at the end.
      DNSName: `Weighted.${domain}`,
      EvaluateTargetHealth: false,
    },
  });
}

describeE2e("Route 53 in one deployment", () => {
  const scope = { app: runPrefix, stage: "e2e" };
  let dir: string;
  let runtime: NodeDurableRuntime;
  let executions = 0;

  const collect = (values: typeof original) =>
    collectResourceGraph(() => declare(values), { scope });

  async function deploy(values: typeof original) {
    const decisions: Record<string, string[]> = {};
    const { resources } = await collect(values);
    await runHoldingDeployment({
      workflowId: "deploy",
      executionId: `deploy-${++executions}`,
      resources,
      runtime,
      emit: (event) => {
        if (event.event !== "reconciler.deploy.decision") return;
        (decisions[event.decision] ??= []).push(event.resourceId!);
      },
    });
    return decisions;
  }

  async function destroy() {
    const { resources } = await collect(original);
    await runHoldingDeployment({
      workflowId: "destroy",
      executionId: `destroy-${++executions}`,
      resources,
      runtime,
      params: { approval: "all" },
    });
  }

  const outputOf = async (name: string) => {
    const { resources } = await collect(original);
    const found = resources.find(({ declaredId }) => declaredId === name)!;
    return (await runtime.state.get(found.id))!.output as Record<string, any>;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), `${runPrefix}-`));
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: join(dir, "state.db"),
    });
  });

  afterAll(async () => {
    await destroy();
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
    rmSync(dir, { recursive: true });
  });

  it("creates every kind of record set, and then has nothing to change", async () => {
    const { resources } = await collect(original);
    const created = await deploy(original);
    expect(created.create).toHaveLength(resources.length);
    expect(Object.keys(await deploy(original))).toEqual(["noop"]);

    const zone = await outputOf("zone");
    const nameServers = await outputOf("name-servers");
    expect(zone.NameServers).toEqual(nameServers.NameServers);
  });

  it.each([
    [{ zone: `new-${domain}` }, "Replacing this hosted zone"],
    [{ record: `new.${domain}` }, "Replacing this record set"],
    [{ collection: `${runPrefix}-new` }, "can't rename a CIDR collection"],
    [{ setFromZone: true }, "Replacing this reusable delegation set"],
    [{ address: "192.0.2.3" }, "Replacing this version"],
  ])("refuses a replacement for %o", async (change, message) => {
    await expect(deploy({ ...original, ...change })).rejects.toThrow(message);
    expect(Object.keys(await deploy(original))).toEqual(["noop"]);
  });

  it("keeps what someone else uses", async () => {
    const route53 = amazonRoute53Client();
    const { Id } = await outputOf("collection");
    const change = (Action: "PUT" | "DELETE_IF_EXISTS") =>
      patiently(() =>
        route53.changeCidrCollection({
          Id,
          Changes: [
            { LocationName: "office", Action, CidrList: ["192.0.2.0/24"] },
          ],
        }),
      );
    await change("PUT");
    try {
      await expect(destroy()).rejects.toThrow("still has CIDR blocks");
      const { CidrCollections = [] } = await patiently(() =>
        route53.listCidrCollections({}),
      );
      expect(CidrCollections.map((entry) => entry.Id)).toContain(Id);
    } finally {
      await change("DELETE_IF_EXISTS");
    }
  });
});

describeE2e("AmazonRoute53ResourceRecordSet that exists", () => {
  it("refuses to take it over", () =>
    expectConflict({
      prefix: `${runPrefix}-taken`,
      first: () =>
        new AmazonRoute53ResourceRecordSet(
          "first",
          recordSetExample(`${runPrefix}-taken`),
        ),
      second: (params) =>
        new AmazonRoute53ResourceRecordSet("second", {
          config: { ...params, TTL: 5 } as never,
        }),
      refusal: /already exists/,
    }));
});
