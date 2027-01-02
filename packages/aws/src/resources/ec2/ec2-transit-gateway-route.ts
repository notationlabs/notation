// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  deleteAndWait,
  ifFound,
  makeChanges,
  readFirst,
} from "src/resources/ec2/changes";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { EC2TransitGatewayRouteTable } from "src/resources/ec2/ec2-transit-gateway-route-table";
import { createError, readOrMissing } from "src/resources/ec2/shared";
import { findEntry } from "src/resources/utils/find-entry";
import { checkState } from "src/resources/utils/wait";

export type EC2TransitGatewayRouteKey = {
  TransitGatewayRouteTableId: string;
  DestinationCidrBlock: string;
};

export type EC2TransitGatewayRouteUpdateParams = {
  TransitGatewayAttachmentId?: string | null;
  Blackhole?: boolean;
};

export type EC2TransitGatewayRouteSchema = {
  Key: EC2TransitGatewayRouteKey;
  CreateParams: EC2TransitGatewayRouteKey & EC2TransitGatewayRouteUpdateParams;
  UpdateParams: EC2TransitGatewayRouteUpdateParams;
  ReadResult: {};
};

const ec2TransitGatewayRoute = resource<EC2TransitGatewayRouteSchema>({
  type: "aws/ec2/EC2TransitGatewayRoute",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  // EC2 deletes the routes with their table.
  blocksDeleteOf: [EC2TransitGatewayRouteTable.type],
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
});

const key = {
  propertyType: "param",
  presence: "required",
  primaryKey: true,
  immutable: true,
} as const;

const ec2TransitGatewayRouteSchema = ec2TransitGatewayRoute.defineSchema({
  TransitGatewayRouteTableId: { ...key, value: v.string() },
  /** An IPv4 or IPv6 range. */
  DestinationCidrBlock: {
    ...key,
    value: v.pipe(
      v.string(),
      v.rawCheck(({ dataset, addIssue }) => {
        if (!dataset.typed) return;
        const range = dataset.value.includes(":") ? ipv6Cidr : ipv4Cidr;
        const { issues } = v.safeParse(range, dataset.value);
        if (issues) addIssue({ message: issues[0].message });
      }),
    ),
  },
  /** Where the traffic goes. */
  TransitGatewayAttachmentId: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.string()),
    default: null,
  },
  /** Whether the transit gateway drops the traffic. */
  Blackhole: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: false,
  },
} as const);

/**
 * A static route of a transit gateway route table, to an attachment or to
 * nowhere. Deploy changes the target in place, and never takes over an
 * existing static route. It leaves routes that an attachment propagates.
 *
 * Follows the blueprint `aws/ec2/transit-gateway-route` at version 1.1.0.
 */
export const EC2TransitGatewayRoute =
  ec2TransitGatewayRouteSchema.defineOperations({
    create: async (params, context) => {
      const request = routeRequest(params);
      const existing = await readFirst(context, () =>
        ifFound(describe(params)),
      );
      if (existing) {
        throw new Error(
          `The route table ${params.TransitGatewayRouteTableId} already has a static route to ${params.DestinationCidrBlock}. Notation doesn't take over an existing route, so delete it first.`,
        );
      }
      try {
        await ec2Client().createTransitGatewayRoute(request);
      } catch (error) {
        throw createError(error, context);
      }
    },

    read: async (key, context) => {
      const route = await describe(key);
      checkRoute(key, route, context);
      return { ...key, ...targetOf(route) };
    },

    update: async (key, _patch, params, _state, context) => {
      const request = routeRequest({ ...params, ...key });
      const wanted = {
        TransitGatewayAttachmentId: params.TransitGatewayAttachmentId ?? null,
        Blackhole: params.Blackhole ?? false,
      };
      await makeChanges(
        `the route to ${key.DestinationCidrBlock}`,
        context,
        async (at) => {
          const route = await describe(key);
          checkRoute(key, route, at);
          return targetOf(route);
        },
        (live) =>
          live.TransitGatewayAttachmentId ===
            wanted.TransitGatewayAttachmentId &&
          live.Blackhole === wanted.Blackhole
            ? undefined
            : {
                name: "target",
                send: () => ec2Client().replaceTransitGatewayRoute(request),
              },
      );
    },

    delete: (key, _state, context) =>
      deleteAndWait(`the route to ${key.DestinationCidrBlock}`, context, {
        send: () => ec2Client().deleteTransitGatewayRoute(key),
        read: () => describe(key),
      }),

    deriveParams: ({ config }) => {
      checkTarget(config);
      return {};
    },
  });

export type EC2TransitGatewayRouteInstance = InstanceType<
  typeof EC2TransitGatewayRoute
>;

type Route = Awaited<ReturnType<typeof describe>>;

/** Finds the static route, and not one that an attachment propagates. */
async function describe({
  TransitGatewayRouteTableId,
  DestinationCidrBlock,
}: EC2TransitGatewayRouteKey) {
  const route = await readOrMissing("The transit gateway route", () =>
    findEntry(
      async (NextToken) => {
        const page = await ec2Client().searchTransitGatewayRoutes({
          TransitGatewayRouteTableId,
          Filters: [
            {
              Name: "route-search.exact-match",
              Values: [DestinationCidrBlock],
            },
          ],
          NextToken,
        });
        return {
          entries: page.Routes?.filter(
            ({ Type, State }) => Type === "static" && State !== "deleted",
          ),
          next: page.NextToken,
        };
      },
      (entry) => [entry.DestinationCidrBlock],
      [DestinationCidrBlock],
    ),
  );
  if (!route) {
    throw new ResourceNotFoundError("The transit gateway route was not found");
  }
  return route;
}

const checkRoute = (
  key: EC2TransitGatewayRouteKey,
  route: Route,
  context: Parameters<typeof checkState>[3],
) =>
  checkState(
    `the route to ${key.DestinationCidrBlock}`,
    route.State,
    { changing: ["pending", "deleting"], failed: [] },
    context,
  );

/** A route whose attachment is gone is a blackhole too, but has a target. */
function targetOf(route: Route) {
  const id = route.TransitGatewayAttachments?.[0]?.TransitGatewayAttachmentId;
  return {
    TransitGatewayAttachmentId: id ?? null,
    Blackhole: !id && route.State === "blackhole",
  };
}

function checkTarget(params: {
  TransitGatewayAttachmentId?: unknown;
  Blackhole?: unknown;
}): void {
  if (!params.TransitGatewayAttachmentId === !params.Blackhole) {
    throw new Error(
      "Set either TransitGatewayAttachmentId, or Blackhole to true.",
    );
  }
}

function routeRequest(
  params: EC2TransitGatewayRouteKey & EC2TransitGatewayRouteUpdateParams,
) {
  checkTarget(params);
  const { TransitGatewayRouteTableId, DestinationCidrBlock } = params;
  return {
    TransitGatewayRouteTableId,
    DestinationCidrBlock,
    ...(params.Blackhole
      ? { Blackhole: true }
      : { TransitGatewayAttachmentId: params.TransitGatewayAttachmentId! }),
  };
}
