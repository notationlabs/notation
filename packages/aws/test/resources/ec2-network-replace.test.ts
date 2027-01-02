import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EC2Subnet, EC2Vpc } from "src/resources/ec2";
import { fakeDeploys } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

let deploys: ReturnType<typeof fakeDeploys>;
beforeEach(() => {
  let vpcs = 0;
  let subnets = 0;
  const off = { Value: false };
  deploys = fakeDeploys(
    "ec2",
    "EC2Client",
    {
      CreateVpc: () => ({ Vpc: { VpcId: `vpc-${++vpcs}` } }),
      DescribeVpcs: ({ VpcIds: [VpcId] }) => ({
        Vpcs: [{ VpcId, State: "available", Tags: [] }],
      }),
      DescribeVpcAttribute: ({ VpcId }) => ({
        VpcId,
        EnableDnsSupport: { Value: true },
        EnableDnsHostnames: off,
        EnableNetworkAddressUsageMetrics: off,
      }),
      ModifyVpcAttribute: () => ({}),
      DeleteVpc: () => ({}),
      CreateSubnet: () => ({ Subnet: { SubnetId: `subnet-${++subnets}` } }),
      DescribeSubnets: ({ SubnetIds: [SubnetId] }) => ({
        Subnets: [
          {
            SubnetId,
            State: "available",
            MapPublicIpOnLaunch: false,
            AssignIpv6AddressOnCreation: false,
            EnableDns64: false,
            PrivateDnsNameOptionsOnLaunch: {
              HostnameType: "ip-name",
              EnableResourceNameDnsARecord: false,
              EnableResourceNameDnsAAAARecord: false,
            },
            Tags: [],
          },
        ],
      }),
      ModifySubnetAttribute: () => ({}),
      DeleteSubnet: () => ({}),
      CreateTags: () => ({}),
      DeleteTags: () => ({}),
    },
    [EC2Vpc, EC2Subnet],
  );
});
afterEach(() => deploys.close());

const network = (vpc: object, subnet: object) => () => {
  const main = new EC2Vpc("main", {
    config: { CidrBlock: "10.0.0.0/16", ...vpc },
  });
  new EC2Subnet("a", {
    config: {
      VpcId: main.outputRef("VpcId"),
      CidrBlock: "10.0.0.0/24",
      ...subnet,
    },
  });
};
const replaced = () =>
  deploys.calls().filter((call) => /^(Delete(Vpc|Subnet)|Create)/.test(call));
const first = ["CreateVpc", "CreateSubnet"];

it.each([
  ["VPC", { AmazonProvidedIpv6CidrBlock: true }, {}],
  ["VPC", { Ipv6Pool: "pool-1", Ipv6CidrBlock: "2001:db8::/56" }, {}],
  ["subnet", {}, { Ipv6CidrBlock: "2001:db8::/64" }],
  ["subnet", {}, { Ipv6IpamPoolId: "ipam-1", Ipv6NetmaskLength: 64 }],
])("doesn't replace a %s for an IPv6 input", async (kind, vpc, subnet) => {
  await deploys.deploy(network({}, {}));
  await expect(deploys.deploy(network(vpc, subnet))).rejects.toThrow(
    `a replace would delete the ${kind}. Set it back`,
  );
  expect(replaced()).toEqual(first);
  await deploys.deploy(network({}, {}));
  expect(replaced()).toEqual(first);
});

it.each([
  ["VPC", { CidrBlock: "10.1.0.0/16" }, {}],
  ["subnet", {}, { CidrBlock: "10.0.1.0/24" }],
  // The new zone needs another subnet, so the refusal doesn't apply.
  ["subnet", {}, { AvailabilityZone: "b", Ipv6CidrBlock: "2001:db8::/64" }],
])("asks before it replaces a %s", async (_kind, vpc, subnet) => {
  await deploys.deploy(network({}, {}));
  await expect(deploys.deploy(network(vpc, subnet))).rejects.toThrow(
    "This run would delete data",
  );
  expect(replaced()).toEqual(first);
});

it("changes the tags in place", async () => {
  await deploys.deploy(network({}, {}));
  const Tags = { Team: "web" };
  await deploys.deploy(network({ Tags }, { Tags }));
  expect(replaced()).toEqual([...first, "CreateTags", "CreateTags"]);
});
