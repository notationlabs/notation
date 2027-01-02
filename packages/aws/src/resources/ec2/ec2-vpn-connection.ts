// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import {
  createNew,
  deleteAndWait,
  makeChanges,
  refuseRemoval,
} from "src/resources/ec2/changes";
import { ipv4Cidr, ipv6Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import { EC2CustomerGateway } from "src/resources/ec2/ec2-customer-gateway";
import { EC2TransitGateway } from "src/resources/ec2/ec2-transit-gateway";
import { EC2VpnGateway } from "src/resources/ec2/ec2-vpn-gateway";
import { readOne, setTags, tagsValue } from "src/resources/ec2/shared";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";

const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const oneOrMore = <T extends v.GenericSchema>(value: T) =>
  v.optional(v.pipe(v.array(v.strictObject({ Value: value })), v.minLength(1)));
const logFormat = v.optional(v.picklist(["json", "text"]));

const keyExchanges = v.optional(
  v.array(
    v.strictObject({
      AdditionalKeyExchangeRound: whole(1, 7),
      KeyExchangeMethods: v.optional(
        v.array(v.strictObject({ Value: v.pipe(v.number(), v.integer()) })),
      ),
      Requirement: v.optional(v.picklist(["required", "optional"])),
    }),
  ),
);

/**
 * The settings of a tunnel. It has no `PreSharedKey`, because deploy would
 * write the key to the state.
 */
const tunnel = v.strictObject({
  /** A /30 range inside 169.254.0.0/16. */
  TunnelInsideCidr: v.optional(ipv4Cidr),
  /** A /126 range inside fd00::/8. */
  TunnelInsideIpv6Cidr: v.optional(ipv6Cidr),
  Phase1LifetimeSeconds: v.optional(whole(900, 28_800)),
  Phase2LifetimeSeconds: v.optional(whole(900, 3_600)),
  RekeyMarginTimeSeconds: v.optional(whole(60, 1_800)),
  RekeyFuzzPercentage: v.optional(whole(0, 100)),
  ReplayWindowSize: v.optional(whole(64, 2_048)),
  DPDTimeoutSeconds: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(30)),
  ),
  DPDTimeoutAction: v.optional(v.picklist(["clear", "none", "restart"])),
  Phase1EncryptionAlgorithms: oneOrMore(v.string()),
  Phase2EncryptionAlgorithms: oneOrMore(v.string()),
  Phase1IntegrityAlgorithms: oneOrMore(v.string()),
  Phase2IntegrityAlgorithms: oneOrMore(v.string()),
  Phase1DHGroupNumbers: oneOrMore(v.pipe(v.number(), v.integer())),
  Phase2DHGroupNumbers: oneOrMore(v.pipe(v.number(), v.integer())),
  IKEVersions: oneOrMore(v.picklist(["ikev1", "ikev2"])),
  /** `start` lets AWS start the tunnel, and `add` waits for your device. */
  StartupAction: v.optional(v.picklist(["add", "start"])),
  LogOptions: v.optional(
    v.strictObject({
      CloudWatchLogOptions: v.optional(
        v.strictObject({
          LogEnabled: v.optional(v.boolean()),
          LogGroupArn: v.optional(v.string()),
          LogOutputFormat: logFormat,
          BgpLogEnabled: v.optional(v.boolean()),
          BgpLogGroupArn: v.optional(v.string()),
          BgpLogOutputFormat: logFormat,
        }),
      ),
    }),
  ),
  EnableTunnelLifecycleControl: v.optional(v.boolean()),
  Phase1AdditionalKeyExchanges: keyExchanges,
  Phase2AdditionalKeyExchanges: keyExchanges,
});

export type EC2VpnTunnelOptions = v.InferOutput<typeof tunnel>;

export type EC2VpnConnectionUpdateParams = {
  CustomerGatewayId: string;
  VpnGatewayId?: string | null;
  TransitGatewayId?: string | null;
  LocalIpv4NetworkCidr?: string;
  RemoteIpv4NetworkCidr?: string;
  LocalIpv6NetworkCidr?: string;
  RemoteIpv6NetworkCidr?: string;
  TunnelBandwidth?: "standard" | "large";
  Tags?: Tags;
};

export type EC2VpnConnectionCreateParams = EC2VpnConnectionUpdateParams & {
  Type: "ipsec.1";
  VpnConcentratorId?: string;
  PreSharedKeyStorage?: string;
  StaticRoutesOnly?: boolean;
  EnableAcceleration?: boolean;
  TunnelInsideIpVersion?: "ipv4" | "ipv6";
  OutsideIpAddressType?: "PrivateIpv4" | "PublicIpv4" | "Ipv6";
  TransportTransitGatewayAttachmentId?: string;
  TunnelOptions?: EC2VpnTunnelOptions[];
};

export type EC2VpnConnectionSchema = {
  Key: { VpnConnectionId: string };
  CreateParams: EC2VpnConnectionCreateParams;
  UpdateParams: EC2VpnConnectionUpdateParams;
  ReadResult: { TunnelAddresses?: string[]; PreSharedKeyArn?: string };
};

const ec2VpnConnection = resource<EC2VpnConnectionSchema>({
  type: "aws/ec2/EC2VpnConnection",
  provider: "@notation/aws/resources/ec2",
  deletes: "the addresses and pre-shared keys of the VPN tunnels",
  // EC2 refuses to delete these while the connection uses them.
  blocksDeleteOf: [
    EC2CustomerGateway.type,
    EC2VpnGateway.type,
    EC2TransitGateway.type,
  ],
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;

const ec2VpnConnectionSchema = ec2VpnConnection.defineSchema({
  VpnConnectionId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(["ipsec.1"]),
  },
  /** Your end of the connection. */
  CustomerGatewayId: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** The AWS end of the connection, for one VPC. */
  VpnGatewayId: { ...optional, value: v.nullable(v.string()) },
  /** The AWS end of the connection, for a transit gateway. */
  TransitGatewayId: { ...optional, value: v.nullable(v.string()) },
  VpnConcentratorId: { ...fixed, value: v.string() },
  /**
   * Where AWS keeps the pre-shared keys. With `SecretsManager`, the output
   * `PreSharedKeyArn` is the ARN of the secret.
   */
  PreSharedKeyStorage: { ...fixed, value: v.string() },
  /** Whether you add the routes yourself. Otherwise the devices use BGP. */
  StaticRoutesOnly: { ...fixed, value: v.boolean() },
  EnableAcceleration: { ...fixed, value: v.boolean() },
  TunnelInsideIpVersion: { ...fixed, value: v.picklist(["ipv4", "ipv6"]) },
  OutsideIpAddressType: {
    ...fixed,
    value: v.picklist(["PrivateIpv4", "PublicIpv4", "Ipv6"]),
  },
  /** The attachment that carries a VPN with private addresses. */
  TransportTransitGatewayAttachmentId: { ...fixed, value: v.string() },
  /** The settings of the two tunnels. AWS's defaults if it is left out. */
  TunnelOptions: { ...fixed, value: v.pipe(v.array(tunnel), v.maxLength(2)) },
  /** The ranges on your side of the connection. */
  LocalIpv4NetworkCidr: { ...optional, value: ipv4Cidr },
  /** The ranges on the AWS side of the connection. */
  RemoteIpv4NetworkCidr: { ...optional, value: ipv4Cidr },
  LocalIpv6NetworkCidr: { ...optional, value: ipv6Cidr },
  RemoteIpv6NetworkCidr: { ...optional, value: ipv6Cidr },
  TunnelBandwidth: { ...optional, value: v.picklist(["standard", "large"]) },
  Tags: { ...optional, value: tagsValue, default: {} },
  /** The public addresses of the tunnels on the AWS side. */
  TunnelAddresses: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
  PreSharedKeyArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

const refuseSettingRemoval = refuseRemoval<EC2VpnConnectionCreateParams>(
  "LocalIpv4NetworkCidr",
  "RemoteIpv4NetworkCidr",
  "LocalIpv6NetworkCidr",
  "RemoteIpv6NetworkCidr",
  "TunnelBandwidth",
);

/**
 * A Site-to-Site VPN connection with two tunnels. AWS makes the pre-shared
 * keys. Deploy never takes, returns or stores them, and never returns the
 * configuration for your device, which contains them.
 *
 * Follows the blueprint `aws/ec2/vpn-connection` at version 1.1.0.
 */
export const EC2VpnConnection = ec2VpnConnectionSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    const {
      CustomerGatewayId,
      Type,
      VpnGatewayId,
      TransitGatewayId,
      VpnConcentratorId,
      PreSharedKeyStorage,
      Tags,
      ...Options
    } = params;
    const VpnConnectionId = await createNew("VPN connection", context, {
      existing: async () =>
        ((await ec2.describeVpnConnections({})).VpnConnections ?? []).map(
          (connection) => connection.VpnConnectionId,
        ),
      create: () =>
        ec2.createVpnConnection({
          CustomerGatewayId,
          Type,
          VpnGatewayId: VpnGatewayId ?? undefined,
          TransitGatewayId: TransitGatewayId ?? undefined,
          VpnConcentratorId,
          PreSharedKeyStorage,
          Options,
          TagSpecifications: tagSpecifications(Tags, "vpn-connection"),
        }),
      idOf: ({ VpnConnection }) => VpnConnection?.VpnConnectionId,
    });
    return { VpnConnectionId };
  },

  // The fixed fields are left out, because EC2 can't change them.
  read: async (key, context) => {
    const live = await describe(key.VpnConnectionId);
    checkConnection(live, context);
    return {
      ...key,
      CustomerGatewayId: live.CustomerGatewayId,
      VpnGatewayId: live.VpnGatewayId || null,
      TransitGatewayId: live.TransitGatewayId || null,
      LocalIpv4NetworkCidr: live.LocalIpv4NetworkCidr,
      RemoteIpv4NetworkCidr: live.RemoteIpv4NetworkCidr,
      LocalIpv6NetworkCidr: live.LocalIpv6NetworkCidr,
      RemoteIpv6NetworkCidr: live.RemoteIpv6NetworkCidr,
      TunnelBandwidth: live.TunnelBandwidth,
      Tags: live.Tags,
      TunnelAddresses: live.TunnelAddresses,
      PreSharedKeyArn: live.PreSharedKeyArn,
    };
  },

  update: async (key, patch, params, _state, context) => {
    const id = key.VpnConnectionId;
    const live = await makeChanges(
      id,
      context,
      async (at) => {
        const connection = await describe(id);
        checkConnection(connection, at);
        return connection;
      },
      (connection) => nextChange(connection, params),
    );
    if ("Tags" in patch) await setTags(id, live.Tags, params.Tags ?? {});
  },

  delete: (key, _state, context) =>
    deleteAndWait(key.VpnConnectionId, context, {
      send: () => ec2Client().deleteVpnConnection(key),
      read: () => describe(key.VpnConnectionId),
    }),

  rejectChange: (previous, desired, context) => {
    if (!context.replace && desired && targetOf(previous) !== undefined) {
      if (targetOf(desired) === undefined) {
        return "EC2 has no call that removes the gateway of a VPN connection. Set another VpnGatewayId or TransitGatewayId instead.";
      }
    }
    return refuseSettingRemoval(previous, desired, context);
  },

  deriveParams: ({ config }) => {
    if (config.VpnGatewayId && config.TransitGatewayId) {
      throw new Error("Set either VpnGatewayId or TransitGatewayId.");
    }
    return {};
  },
});

export type EC2VpnConnectionInstance = InstanceType<typeof EC2VpnConnection>;

const SETTINGS = [
  "LocalIpv4NetworkCidr",
  "RemoteIpv4NetworkCidr",
  "LocalIpv6NetworkCidr",
  "RemoteIpv6NetworkCidr",
  "TunnelBandwidth",
] as const;

const targetOf = (params: {
  VpnGatewayId?: string | null;
  TransitGatewayId?: string | null;
}) => params.TransitGatewayId ?? params.VpnGatewayId ?? undefined;

type Connection = Awaited<ReturnType<typeof describe>>;

/** Returns the next change. Each one can interrupt the tunnels for a while. */
function nextChange(live: Connection, params: EC2VpnConnectionUpdateParams) {
  const ec2 = ec2Client();
  const { VpnConnectionId } = live;
  const { CustomerGatewayId } = params;
  const target = targetOf(params);
  if (target !== undefined && target !== targetOf(live)) {
    const gateway = params.TransitGatewayId
      ? { TransitGatewayId: target }
      : { VpnGatewayId: target };
    return {
      name: "gateway",
      send: () => ec2.modifyVpnConnection({ VpnConnectionId, ...gateway }),
    };
  }
  if (CustomerGatewayId !== live.CustomerGatewayId) {
    return {
      name: "CustomerGatewayId",
      send: () =>
        ec2.modifyVpnConnection({ VpnConnectionId, CustomerGatewayId }),
    };
  }
  const changed = SETTINGS.filter(
    (name) => params[name] !== undefined && params[name] !== live[name],
  );
  if (changed.length === 0) return undefined;
  return {
    name: "options",
    send: () =>
      ec2.modifyVpnConnectionOptions({
        VpnConnectionId,
        ...Object.fromEntries(changed.map((name) => [name, params[name]])),
      }),
  };
}

/**
 * Reads a connection. Picks the members that deploy needs, because the answer
 * also has the pre-shared keys, in `CustomerGatewayConfiguration` and in
 * `TunnelOptions`.
 */
async function describe(id: string) {
  const { Options, ...live } = await readOne("The VPN connection", async () => {
    const { VpnConnections } = await ec2Client().describeVpnConnections({
      VpnConnectionIds: [id],
    });
    return VpnConnections;
  });
  // EC2 still lists a deleted connection for a while.
  if (live.State === "deleted") {
    throw new ResourceNotFoundError("The VPN connection was deleted");
  }
  return {
    VpnConnectionId: id,
    // EC2 also has the state `modifying`, which the blueprint leaves out.
    State: live.State as string,
    CustomerGatewayId: live.CustomerGatewayId,
    VpnGatewayId: live.VpnGatewayId,
    TransitGatewayId: live.TransitGatewayId,
    LocalIpv4NetworkCidr: Options?.LocalIpv4NetworkCidr,
    RemoteIpv4NetworkCidr: Options?.RemoteIpv4NetworkCidr,
    LocalIpv6NetworkCidr: Options?.LocalIpv6NetworkCidr,
    RemoteIpv6NetworkCidr: Options?.RemoteIpv6NetworkCidr,
    TunnelBandwidth: Options?.TunnelBandwidth,
    Tags: tagsOfList(live.Tags, "Key", "Value"),
    TunnelAddresses: (Options?.TunnelOptions ?? []).flatMap(
      ({ OutsideIpAddress }) => OutsideIpAddress ?? [],
    ),
    PreSharedKeyArn: live.PreSharedKeyArn || undefined,
  };
}

const checkConnection = (
  { VpnConnectionId, State }: Connection,
  context: Parameters<typeof checkState>[3],
) =>
  checkState(
    VpnConnectionId,
    State,
    { changing: ["pending", "modifying", "deleting"], failed: [] },
    context,
  );
