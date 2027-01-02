// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { addEntry, found } from "src/resources/ec2/client-vpn";
import {
  deleteAndWait,
  isFound,
  readOrMissing,
} from "src/resources/ec2/shared";
import { findEntry } from "src/resources/utils/find-entry";
import { checkState } from "src/resources/utils/wait";

export type EC2ClientVpnRouteKey = {
  ClientVpnEndpointId: string;
  DestinationCidrBlock: string;
  TargetVpcSubnetId?: string;
};

export type EC2ClientVpnRouteSchema = {
  Key: EC2ClientVpnRouteKey;
  CreateParams: EC2ClientVpnRouteKey & { Description?: string };
  UpdateParams: {};
  ReadResult: {};
};

const ec2ClientVpnRoute = resource<EC2ClientVpnRouteSchema>({
  type: "aws/ec2/EC2ClientVpnRoute",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
});

const fixed = { propertyType: "param", immutable: true } as const;

const ec2ClientVpnRouteSchema = ec2ClientVpnRoute.defineSchema({
  ClientVpnEndpointId: {
    ...fixed,
    presence: "required",
    secondaryKey: true,
    value: v.string(),
  },
  /** The addresses that the route leads to, such as `10.0.0.0/16`. */
  DestinationCidrBlock: {
    ...fixed,
    presence: "required",
    primaryKey: true,
    value: v.union([ipv4Cidr, ipv6Cidr]),
  },
  /**
   * A subnet that is associated with the endpoint. Leave it out only if the
   * endpoint uses a transit gateway.
   */
  TargetVpcSubnetId: {
    ...fixed,
    presence: "optional",
    secondaryKey: true,
    // EC2 also takes `local`, but doesn't say what a read then returns.
    value: v.pipe(
      v.string(),
      v.startsWith("subnet-", "Expected the ID of a subnet"),
    ),
  },
  Description: { ...fixed, presence: "optional", value: v.string() },
} as const);

/**
 * A route of a Client VPN endpoint. Deploy fails if the endpoint already has
 * the route, such as the one that EC2 adds for the VPC of an associated subnet.
 *
 * Follows the blueprint `aws/ec2/client-vpn-route` at version 1.1.0.
 */
export const EC2ClientVpnRoute = ec2ClientVpnRouteSchema.defineOperations({
  create: (params, context) =>
    addEntry(nameOf(params), context, (ClientToken) =>
      ec2Client().createClientVpnRoute({ ...params, ClientToken }),
    ),

  // The description is left out, because EC2 can't change it.
  read: async (key, context) => {
    const { Status } = await describe(key);
    checkState(
      nameOf(key),
      Status?.Code,
      { changing: ["creating", "deleting"], failed: ["failed"] },
      context,
    );
    return key;
  },

  delete: (key, _state, context) =>
    deleteAndWait(nameOf(key), context, {
      delete: () => ec2Client().deleteClientVpnRoute(key),
      exists: () => isFound(() => describe(key)),
    }),
});

export type EC2ClientVpnRouteInstance = InstanceType<typeof EC2ClientVpnRoute>;

const nameOf = (key: EC2ClientVpnRouteKey) =>
  `the route to ${key.DestinationCidrBlock}${key.TargetVpcSubnetId ? ` through ${key.TargetVpcSubnetId}` : ""}`;

const describe = async (key: EC2ClientVpnRouteKey) =>
  found(
    nameOf(key),
    await readOrMissing(nameOf(key), () =>
      findEntry(
        async (NextToken) => {
          const page = await ec2Client().describeClientVpnRoutes({
            ClientVpnEndpointId: key.ClientVpnEndpointId,
            NextToken,
          });
          return { entries: page.Routes, next: page.NextToken };
        },
        // A route to a transit gateway has no subnet.
        (route) => [route.DestinationCidr, route.TargetSubnet || ""],
        [key.DestinationCidrBlock, key.TargetVpcSubnetId ?? ""],
      ),
    ),
  );
