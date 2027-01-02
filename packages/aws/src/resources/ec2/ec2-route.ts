// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type {
  CreateRouteInput,
  DeleteRouteInput,
} from "@notation/blueprints-aws-ec2";
import { ifFound, readFirst } from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { EC2RouteTable } from "src/resources/ec2/ec2-route-table";
import { createError, readOne, remove } from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";

// EC2 also returns the network interface of an instance, so the instance
// comes first.
const TARGETS = [
  "GatewayId",
  "NatGatewayId",
  "InstanceId",
  "NetworkInterfaceId",
  "TransitGatewayId",
  "VpcPeeringConnectionId",
  "EgressOnlyInternetGatewayId",
  "CarrierGatewayId",
  "LocalGatewayId",
  "CoreNetworkArn",
  "OdbNetworkArn",
] as const;

type Target = (typeof TARGETS)[number];

export type EC2RouteTargets = { [K in Target]?: string | null };

export type EC2RouteKey = { RouteTableId: string; Destination: string };

export type EC2RouteSchema = {
  Key: EC2RouteKey;
  CreateParams: EC2RouteKey & EC2RouteTargets;
  UpdateParams: EC2RouteTargets;
  ReadResult: {};
};

const ec2Route = resource<EC2RouteSchema>({
  type: "aws/ec2/EC2Route",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  // EC2 deletes the routes with their table.
  blocksDeleteOf: [EC2RouteTable.type],
  requireCreateResult: true,
  readLagsCreate: true,
});

const target = {
  propertyType: "param",
  presence: "optional",
  value: v.nullable(v.string()),
  default: null,
} as const;

const ec2RouteSchema = ec2Route.defineSchema({
  RouteTableId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.string(),
  },
  /** An IPv4 range, an IPv6 range, or the ID of a prefix list. */
  Destination: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed || dataset.value.startsWith("pl-")) return;
        const range = dataset.value.includes(":") ? ipv6Cidr : ipv4Cidr;
        const { issues } = v.safeParse(range, dataset.value);
        if (issues) addIssue({ message: issues[0].message });
      }),
    ),
  },
  /** An internet gateway or a virtual private gateway. */
  GatewayId: target,
  NatGatewayId: target,
  InstanceId: target,
  NetworkInterfaceId: target,
  TransitGatewayId: target,
  VpcPeeringConnectionId: target,
  /** For IPv6 only. */
  EgressOnlyInternetGatewayId: target,
  CarrierGatewayId: target,
  LocalGatewayId: target,
  CoreNetworkArn: target,
  OdbNetworkArn: target,
} as const);

/**
 * A static route of a route table, with one target. Deploy changes the target
 * in place, and never takes over a route that already exists.
 *
 * Follows the blueprint `aws/ec2/route` at version 1.1.0.
 */
export const EC2Route = ec2RouteSchema.defineOperations({
  create: async (params, context) => {
    const request = routeRequest(params);
    // EC2 accepts a route that is the same as an existing one.
    if (await readFirst(context, () => ifFound(describe(params)))) {
      throw new Error(
        `The route table ${params.RouteTableId} already has a route to ${params.Destination}. Notation doesn't take over an existing route, so delete it first.`,
      );
    }
    try {
      await ec2Client().createRoute(request as CreateRouteInput);
    } catch (error) {
      throw createError(error, context);
    }
  },

  read: async (key, _context, params) => {
    const route = await describe(key);
    // A route to the network interface of an instance has both targets.
    const shown =
      TARGETS.find((name) => route[name] && route[name] === params?.[name]) ??
      TARGETS.find((name) => route[name]);
    const targets = Object.fromEntries(
      TARGETS.map((name) => [name, name === shown ? route[name] : null]),
    ) as Record<Target, string | null>;
    return { ...key, ...targets };
  },

  update: async (key, _patch, params) => {
    const request = routeRequest({ ...params, ...key });
    try {
      await ec2Client().replaceRoute(request);
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: (key) =>
    remove(() =>
      ec2Client().deleteRoute(destinationRequest(key) as DeleteRouteInput),
    ),
});

export type EC2RouteInstance = InstanceType<typeof EC2Route>;

/** Finds the route that a create made. */
async function describe(key: EC2RouteKey) {
  const { RouteTableId, ...destination } = destinationRequest(key);
  const [[name, value]] = Object.entries(destination) as [
    [keyof typeof destination, string],
  ];
  const table = await readOne("The route table", async () => {
    const { RouteTables } = await ec2Client().describeRouteTables({
      RouteTableIds: [RouteTableId],
    });
    return RouteTables;
  });
  // A gateway or the VPC itself can add a route to the same destination.
  const route = table.Routes?.find(
    (entry) => entry[name] === value && entry.Origin === "CreateRoute",
  );
  if (!route) throw new ResourceNotFoundError("The route was not found");
  return route;
}

function destinationRequest({ RouteTableId, Destination }: EC2RouteKey) {
  if (Destination.startsWith("pl-")) {
    return { RouteTableId, DestinationPrefixListId: Destination };
  }
  return Destination.includes(":")
    ? { RouteTableId, DestinationIpv6CidrBlock: Destination }
    : { RouteTableId, DestinationCidrBlock: Destination };
}

function routeRequest(params: EC2RouteKey & EC2RouteTargets) {
  const names = TARGETS.filter((name) => params[name]);
  if (names.length !== 1) {
    throw new Error(
      `The route to ${params.Destination} needs exactly one target, but has ${names.join(" and ") || "none"}`,
    );
  }
  return { ...destinationRequest(params), [names[0]!]: params[names[0]!] };
}
