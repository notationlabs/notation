import { it } from "vitest";
import type { BaseResource } from "@notation/resource";
import * as ec2 from "src/resources/ec2";
import { describeE2e, runPrefix } from "../e2e";
import { useVpcSlot } from "../ec2";
import { expectConflict } from "./conflict";
import { example as association } from "./ec2-dhcp-options-association.example";
import { example as flowLog } from "./ec2-flow-log.example";
import { example as keyPair } from "./ec2-key-pair.example";
import { example as entry } from "./ec2-network-acl-entry.example";
import { example as placementGroup } from "./ec2-placement-group.example";
import { example as route } from "./ec2-route.example";
import { example as range } from "./ec2-vpc-cidr-block-association.example";

// Deploy must not take over what another deployment has made, because a later
// destroy would then delete it.
describeE2e("EC2 resources that exist already", () => {
  useVpcSlot();

  it.each([
    ["EC2KeyPair", keyPair, /already exists/],
    ["EC2PlacementGroup", placementGroup, /Refusing to take over an existing/],
    ["EC2NetworkAclEntry", entry, /already has an inbound entry 100/],
    ["EC2Route", route, /already has a route to/],
    [
      "EC2VpcCidrBlockAssociation",
      range,
      /doesn't make a second one|conflicts with/,
    ],
    ["EC2FlowLog", flowLog, /already has a flow log with the same settings/],
    ["EC2DhcpOptionsAssociation", association, /already uses the DHCP options/],
  ] as const)("refuses to take over an %s", async (name, example, refusal) => {
    const Resource = ec2[name] as unknown as new (
      id: string,
      options: object,
    ) => BaseResource;
    await expectConflict({
      prefix: runPrefix,
      first: () => new Resource("first", example(runPrefix)),
      second: (config) => new Resource("second", { config }),
      refusal,
    });
  });
});
