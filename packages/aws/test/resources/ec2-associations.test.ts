import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ResourceNotFoundError,
  type BaseResource,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  EC2DhcpOptionsAssociation,
  EC2ElasticIpAssociation,
  EC2TransitGatewayRouteTableAssociation,
} from "src/resources/ec2";
import { lostReply, settle } from "../settle";
import { fakeDeploys, refusal } from "./fake-deploy";

const answers: Record<string, (input: any) => any> = {};
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  for (const name of Object.keys(answers)) delete answers[name];
  fake = fakeDeploys("ec2", "EC2Client", answers, [
    EC2DhcpOptionsAssociation,
    EC2ElasticIpAssociation,
    EC2TransitGatewayRouteTableAssociation,
  ]);
});
afterEach(() => fake.close());

const create = (resource: BaseResource, config: object) =>
  settle(
    (context?: ResourceOperationContext) =>
      resource.create(config, context) as Promise<any>,
  );

describe("EC2ElasticIpAssociation", () => {
  const config = { AllocationId: "eipalloc-1", InstanceId: "i-1" };
  const declare = (changes: object = {}) =>
    new EC2ElasticIpAssociation("address", {
      config: { ...config, ...changes },
    });
  let addresses: Record<string, string | undefined>[];

  beforeEach(() => {
    addresses = [{ AllocationId: "eipalloc-1", PublicIp: "192.0.2.1" }];
    const fields: Record<string, string> = {
      "association-id": "AssociationId",
      "instance-id": "InstanceId",
      "network-interface-id": "NetworkInterfaceId",
      "private-ip-address": "PrivateIpAddress",
    };
    answers.DescribeAddresses = ({ AllocationIds, Filters = [] }) => ({
      Addresses: addresses.filter(
        (address) =>
          (!AllocationIds || AllocationIds.includes(address.AllocationId)) &&
          Filters.every(({ Name, Values }: any) =>
            Values.includes(address[fields[Name]!]),
          ),
      ),
    });
    answers.AssociateAddress = ({ AllocationId, ...target }) => {
      const address = addresses.find(
        (entry) => entry.AllocationId === AllocationId,
      )!;
      delete target.AllowReassociation;
      Object.assign(address, target, { AssociationId: "eipassoc-1" });
      return { AssociationId: "eipassoc-1" };
    };
    answers.DisassociateAddress = ({ AssociationId }) => {
      addresses = addresses.map((address) =>
        address.AssociationId === AssociationId
          ? { AllocationId: address.AllocationId, PublicIp: address.PublicIp }
          : address,
      );
    };
  });

  it("associates, changes nothing in the next deploy, and disassociates", async () => {
    await fake.deploy(() => void declare());
    expect(fake.writes).toEqual([
      ["AssociateAddress", { ...config, AllowReassociation: false }],
    ]);
    expect((await fake.record("address")).output.PublicIp).toBe("192.0.2.1");
    await fake.deployWithDrift(() => void declare());
    expect(fake.calls()).toHaveLength(1);
    await fake.destroy();
    expect(fake.writes.at(-1)).toEqual([
      "DisassociateAddress",
      { AssociationId: "eipassoc-1" },
    ]);
  });

  it("never moves an address that something else uses", async () => {
    Object.assign(addresses[0]!, { AssociationId: "a", InstanceId: "i-9" });
    await expect(fake.deploy(() => void declare())).rejects.toThrow();
    expect(fake.reported()).toContain("already associated with i-9");
    expect(fake.writes).toEqual([]);
  });

  it("refuses the address even if it is already on the same instance", async () => {
    Object.assign(addresses[0]!, { AssociationId: "a", InstanceId: "i-1" });
    await expect(create(declare(), config)).rejects.toThrow(
      "already associated with i-1",
    );
    expect(fake.writes).toEqual([]);
  });

  it("doesn't take away the address that the instance already has", async () => {
    addresses.push({
      AllocationId: "eipalloc-2",
      PublicIp: "192.0.2.2",
      AssociationId: "eipassoc-2",
      InstanceId: "i-1",
      PrivateIpAddress: "10.0.0.5",
    });
    await expect(create(declare(), config)).rejects.toThrow(
      "i-1 already has the elastic IP 192.0.2.2",
    );
    expect(fake.writes).toEqual([]);
    // Another private address of the instance is free.
    await create(declare(), { ...config, PrivateIpAddress: "10.0.0.6" });
    expect(fake.calls()).toEqual(["AssociateAddress"]);
  });

  it("finds the association that it made before the reply was lost", async () => {
    const associate = answers.AssociateAddress!;
    answers.AssociateAddress = (input) => {
      associate(input);
      throw lostReply();
    };
    await expect(create(declare(), config)).resolves.toEqual({
      AssociationId: "eipassoc-1",
    });
    expect(fake.calls()).toEqual(["AssociateAddress"]);
  });

  it("doesn't claim what someone else did after a lost reply", async () => {
    answers.AssociateAddress = () => {
      Object.assign(addresses[0]!, { AssociationId: "a", InstanceId: "i-9" });
      throw lostReply();
    };
    await expect(create(declare(), config)).rejects.toThrow(
      "already associated with i-9",
    );
  });

  it("leaves alone an address that has moved elsewhere", async () => {
    await fake.deploy(() => void declare());
    Object.assign(addresses[0]!, { AssociationId: "b", InstanceId: "i-9" });
    await fake.destroy();
    expect(addresses[0]!.InstanceId).toBe("i-9");
  });

  it("needs exactly one target", async () => {
    await expect(
      fake.deploy(() => void declare({ NetworkInterfaceId: "eni-1" })),
    ).rejects.toThrow("Set either InstanceId or NetworkInterfaceId.");
  });

  it("refuses to move to another instance", async () => {
    await fake.deploy(() => void declare());
    await expect(
      fake.deploy(() => void declare({ InstanceId: "i-2" })),
    ).rejects.toThrow("Cannot replace an untested resource");
    expect(fake.calls()).toEqual(["AssociateAddress"]);
  });
});

describe("EC2DhcpOptionsAssociation", () => {
  const config = { VpcId: "vpc-1", DhcpOptionsId: "dopt-shop" };
  const declare = (DhcpOptionsId = "dopt-shop") =>
    new EC2DhcpOptionsAssociation("dns", {
      config: { ...config, DhcpOptionsId },
    });
  const fromAws = [
    { Key: "domain-name", Values: [{ Value: "eu-west-2.compute.internal" }] },
    { Key: "domain-name-servers", Values: [{ Value: "AmazonProvidedDNS" }] },
  ];
  let current: string;
  let sets: Record<string, any>;

  beforeEach(() => {
    current = "dopt-aws";
    sets = { "dopt-aws": { DhcpConfigurations: fromAws, Tags: [] } };
    answers.DescribeVpcs = () => ({
      Vpcs: [{ VpcId: "vpc-1", DhcpOptionsId: current }],
    });
    answers.DescribeDhcpOptions = ({ DhcpOptionsIds: [id] }) => ({
      DhcpOptions: [{ DhcpOptionsId: id, ...sets[id] }],
    });
    answers.AssociateDhcpOptions = ({ DhcpOptionsId }) => {
      current = DhcpOptionsId;
    };
  });

  it("replaces the options of AWS, and leaves the VPC with default", async () => {
    await fake.deploy(() => void declare());
    await fake.deployWithDrift(() => void declare());
    expect(fake.writes).toEqual([["AssociateDhcpOptions", config]]);
    await fake.deploy(() => void declare("dopt-new"));
    expect(current).toBe("dopt-new");
    await fake.destroy();
    expect(current).toBe("default");
    expect(fake.calls()).toHaveLength(3);
  });

  it("accepts a VPC without options", async () => {
    current = "default";
    await create(declare(), config);
    expect(current).toBe("dopt-shop");
  });

  it.each([
    [
      "other servers",
      {
        DhcpConfigurations: [
          fromAws[0],
          { Key: "domain-name-servers", Values: [{ Value: "10.0.0.2" }] },
        ],
      },
    ],
    [
      "one more option",
      {
        DhcpConfigurations: [
          ...fromAws,
          { Key: "ntp-servers", Values: [{ Value: "10.0.0.3" }] },
        ],
      },
    ],
    [
      "another domain",
      {
        DhcpConfigurations: [
          { Key: "domain-name", Values: [{ Value: "corp.example.com" }] },
          fromAws[1],
        ],
      },
    ],
    [
      "tags",
      { DhcpConfigurations: fromAws, Tags: [{ Key: "team", Value: "net" }] },
    ],
  ])("refuses options that someone chose, with %s", async (_, set) => {
    sets["dopt-aws"] = set;
    await expect(create(declare(), config)).rejects.toThrow(
      "already uses the DHCP options dopt-aws",
    );
    expect(fake.writes).toEqual([]);
  });

  it("refuses its own options when it can't know who chose them", async () => {
    current = "dopt-shop";
    sets["dopt-shop"] = { DhcpConfigurations: [] };
    await expect(fake.deploy(() => void declare())).rejects.toThrow();
    expect(fake.reported()).toContain("can't confirm that this deployment");
    expect(fake.writes).toEqual([]);
  });

  it("accepts its own change after a lost reply", async () => {
    sets["dopt-shop"] = { DhcpConfigurations: [] };
    answers.AssociateDhcpOptions = ({ DhcpOptionsId }) => {
      current = DhcpOptionsId;
      throw lostReply();
    };
    await create(declare(), config);
    expect(fake.calls()).toEqual(["AssociateDhcpOptions"]);
  });

  it("restores options that were changed outside deploy", async () => {
    await fake.deploy(() => void declare());
    current = "dopt-aws";
    await fake.deployWithDrift(() => void declare());
    expect(current).toBe("dopt-shop");
  });

  it("doesn't reset options that someone else has associated since", async () => {
    await fake.deploy(() => void declare());
    current = "dopt-other";
    await fake.destroy();
    expect(current).toBe("dopt-other");
  });

  it("refuses the word default", async () => {
    await expect(fake.deploy(() => void declare("default"))).rejects.toThrow(
      "Expected the ID of a set of DHCP options",
    );
  });
});

describe("EC2TransitGatewayRouteTableAssociation", () => {
  const config = {
    TransitGatewayRouteTableId: "tgw-rtb-1",
    TransitGatewayAttachmentId: "tgw-attach-1",
  };
  const declare = () =>
    new EC2TransitGatewayRouteTableAssociation("routes", { config });
  let association: Record<string, string> | undefined;

  beforeEach(() => {
    association = undefined;
    answers.DescribeTransitGatewayAttachments = ({ Filters: [filter] }) => ({
      TransitGatewayAttachments: [
        {
          TransitGatewayAttachmentId: filter.Values[0],
          Association: association,
        },
      ],
    });
    answers.AssociateTransitGatewayRouteTable = (input) => {
      const { TransitGatewayRouteTableId } = input;
      association = { TransitGatewayRouteTableId, State: "associated" };
    };
    answers.DisassociateTransitGatewayRouteTable = () => {
      association = { ...association, State: "disassociating" };
    };
  });

  it("associates, and waits until the delete is done", async () => {
    await fake.deploy(() => void declare());
    await fake.deployWithDrift(() => void declare());
    expect(fake.writes).toEqual([
      ["AssociateTransitGatewayRouteTable", config],
    ]);
    let reads = 0;
    const describeAll = answers.DescribeTransitGatewayAttachments!;
    answers.DescribeTransitGatewayAttachments = (input) => {
      if (association?.State === "disassociating" && ++reads > 2) {
        association = undefined;
      }
      return describeAll(input);
    };
    const resource: BaseResource = declare();
    await settle((context) => resource.delete(config, config, context));
    expect(association).toBeUndefined();
    expect(fake.calls()).toHaveLength(2);
  });

  it.each([
    [{ TransitGatewayRouteTableId: "tgw-rtb-default" }, "tgw-rtb-default"],
    [{ TransitGatewayRouteTableId: "tgw-rtb-1" }, "tgw-rtb-1"],
    [{ TransitGatewayPolicyTableId: "tgw-ptb-1" }, "tgw-ptb-1"],
  ])("never changes an existing association with %o", async (table, id) => {
    association = { ...table, State: "associated" } as Record<string, string>;
    await expect(fake.deploy(() => void declare())).rejects.toThrow();
    expect(fake.reported()).toContain(`already associated with ${id}`);
    expect(fake.writes).toEqual([]);
  });

  it("accepts its own association after a lost reply", async () => {
    const associate = answers.AssociateTransitGatewayRouteTable!;
    answers.AssociateTransitGatewayRouteTable = (input) => {
      associate(input);
      throw lostReply();
    };
    await create(declare(), config);
    expect(fake.calls()).toEqual(["AssociateTransitGatewayRouteTable"]);
  });

  it("keeps the error of a refusal", async () => {
    answers.AssociateTransitGatewayRouteTable = () => {
      throw refusal("IncorrectState", 400, "tgw-attach-1 is in invalid state");
    };
    await expect(create(declare(), config)).rejects.toThrow("invalid state");
  });

  it("takes an association with another table for missing", async () => {
    association = {
      TransitGatewayRouteTableId: "tgw-rtb-2",
      State: "associated",
    };
    const resource: BaseResource = declare();
    await expect(resource.read!(config)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await settle((context) => resource.delete(config, config, context));
    expect(fake.writes).toEqual([]);
  });
});
