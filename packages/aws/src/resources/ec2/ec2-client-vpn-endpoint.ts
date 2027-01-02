// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type { ModifyClientVpnEndpointInput } from "@notation/blueprints-aws-ec2";
import { canonicalCidr, ipv4Cidr } from "src/resources/ec2/cidr";
import { ec2Client } from "src/resources/ec2/client";
import {
  createOnce,
  deleteAndWait,
  isFound,
  readOne,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { isSet } from "src/resources/utils/is-set";
import { settingsOfOthers } from "src/resources/utils/live-members";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { checkState } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "ec2",
    () => import("@notation/blueprints-aws-ec2/client-vpn-endpoint"),
  )
).values;

const text = v.pipe(v.string(), v.minLength(1));
const off = v.strictObject({ Enabled: v.literal(false) });

const authentication = v.variant("Type", [
  v.strictObject({
    Type: v.literal("certificate-authentication"),
    MutualAuthentication: v.strictObject({
      ClientRootCertificateChainArn: text,
    }),
  }),
  v.strictObject({
    Type: v.literal("directory-service-authentication"),
    ActiveDirectory: v.strictObject({ DirectoryId: text }),
  }),
  v.strictObject({
    Type: v.literal("federated-authentication"),
    FederatedAuthentication: v.strictObject({
      SAMLProviderArn: text,
      SelfServiceSAMLProviderArn: v.optional(text),
    }),
  }),
]);

// An option that is off takes no other member, so nobody can expect EC2 to keep
// or to forget one.
const connectionLog = v.variant("Enabled", [
  off,
  v.strictObject({
    Enabled: v.literal(true),
    CloudwatchLogGroup: text,
    /** EC2 chooses one if it is left out. */
    CloudwatchLogStream: v.optional(text),
    IncludeAuthorizationPolicyContext: v.optional(v.boolean()),
  }),
]);

const clientConnect = v.variant("Enabled", [
  off,
  v.strictObject({ Enabled: v.literal(true), LambdaFunctionArn: text }),
]);

const loginBanner = v.variant("Enabled", [
  off,
  v.strictObject({
    Enabled: v.literal(true),
    BannerText: v.pipe(text, v.maxLength(1400)),
  }),
]);

const routeEnforcement = v.strictObject({ Enforced: v.boolean() });

const devicePosture = v.variant("Enabled", [
  off,
  v.strictObject({
    Enabled: v.literal(true),
    TrustProviders: v.pipe(
      v.array(
        v.strictObject({
          TrustProviderType: v.picklist(
            values["DevicePostureOptions.TrustProviders[].TrustProviderType"],
          ),
          TenantId: text,
          PublicSigningKeyUrl: v.optional(text),
        }),
      ),
      v.minLength(1),
    ),
  }),
]);

const transitGateway = v.pipe(
  v.strictObject({
    TransitGatewayId: text,
    AvailabilityZones: v.optional(v.array(text)),
    AvailabilityZoneIds: v.optional(v.array(text)),
  }),
  v.check(
    (gateway) => !gateway.AvailabilityZones || !gateway.AvailabilityZoneIds,
    "Set either AvailabilityZones or AvailabilityZoneIds",
  ),
);

export type EC2ClientVpnEndpointUpdateParams = {
  ServerCertificateArn: string;
  ConnectionLogOptions: v.InferOutput<typeof connectionLog>;
  DnsServers?: string[];
  VpnPort?: 443 | 1194;
  Description?: string;
  SplitTunnel?: boolean;
  SecurityGroupIds?: string[];
  VpcId?: string;
  SelfServicePortal?: (typeof values)["SelfServicePortal"][number];
  ClientConnectOptions?: v.InferOutput<typeof clientConnect>;
  SessionTimeoutHours?: 8 | 10 | 12 | 24;
  ClientLoginBannerOptions?: v.InferOutput<typeof loginBanner>;
  ClientRouteEnforcementOptions?: v.InferOutput<typeof routeEnforcement>;
  DisconnectOnSessionTimeout?: boolean;
  DevicePostureOptions?: v.InferOutput<typeof devicePosture>;
  Tags?: Tags;
};

export type EC2ClientVpnEndpointCreateParams =
  EC2ClientVpnEndpointUpdateParams & {
    AuthenticationOptions: v.InferOutput<typeof authentication>[];
    ClientCidrBlock?: string;
    TransportProtocol?: (typeof values)["TransportProtocol"][number];
    EndpointIpAddressType?: (typeof values)["EndpointIpAddressType"][number];
    TrafficIpAddressType?: (typeof values)["TrafficIpAddressType"][number];
    TransitGatewayConfiguration?: v.InferOutput<typeof transitGateway>;
  };

export type EC2ClientVpnEndpointSchema = {
  Key: { ClientVpnEndpointId: string };
  CreateParams: EC2ClientVpnEndpointCreateParams;
  UpdateParams: EC2ClientVpnEndpointUpdateParams;
  ReadResult: {
    DnsName?: string;
    SelfServicePortalUrl?: string;
    TransitGatewayAttachmentId?: string;
  };
};

const ec2ClientVpnEndpoint = resource<EC2ClientVpnEndpointSchema>({
  type: "aws/ec2/EC2ClientVpnEndpoint",
  provider: "@notation/aws/resources/ec2",
  deletes:
    "DNS name that the clients connect to, and the routes and rules of the endpoint",
  readLagsCreate: true,
  untested: true,
});

const required = { propertyType: "param", presence: "required" } as const;
const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = { ...optional, immutable: true } as const;
const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

const ec2ClientVpnEndpointSchema = ec2ClientVpnEndpoint.defineSchema({
  ClientVpnEndpointId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** How the clients prove who they are. */
  AuthenticationOptions: {
    ...required,
    immutable: true,
    value: v.pipe(v.array(authentication), v.minLength(1)),
  },
  /**
   * The addresses that the clients get, from a /12 to a /22. They can't overlap
   * those of the VPC or of a route.
   */
  ClientCidrBlock: {
    ...fixed,
    value: v.pipe(
      ipv4Cidr,
      v.check((cidr) => {
        const prefix = Number(canonicalCidr(cidr)?.split("/")[1]);
        return prefix >= 12 && prefix <= 22;
      }, "Expected a range from a /12 to a /22"),
    ),
  },
  /** AWS uses `udp` if it is left out. */
  TransportProtocol: { ...fixed, value: v.picklist(values.TransportProtocol) },
  /** AWS uses `ipv4` if it is left out. */
  EndpointIpAddressType: {
    ...fixed,
    value: v.picklist(values.EndpointIpAddressType),
  },
  /** AWS uses `ipv4` if it is left out. */
  TrafficIpAddressType: {
    ...fixed,
    value: v.picklist(values.TrafficIpAddressType),
  },
  /** Connects the endpoint to a transit gateway instead of a VPC. */
  TransitGatewayConfiguration: { ...fixed, value: transitGateway },
  /** The certificate in ACM that the endpoint shows to the clients. */
  ServerCertificateArn: { ...required, value: text },
  ConnectionLogOptions: { ...required, value: connectionLog },
  /**
   * Without any, the clients use the DNS servers of their device. A change
   * disconnects the clients.
   */
  DnsServers: {
    ...optional,
    value: v.pipe(v.array(text), v.maxLength(2)),
    default: [],
  },
  VpnPort: { ...optional, value: v.picklist([443, 1194]), default: 443 },
  Description: { ...optional, value: text },
  /** Whether only the traffic for the routes of the endpoint goes through it. */
  SplitTunnel: { ...optional, value: v.boolean(), default: false },
  /** EC2 uses the default group of the VPC if it is left out. */
  SecurityGroupIds: {
    ...optional,
    value: v.pipe(v.array(text), v.minLength(1), v.maxLength(5)),
  },
  VpcId: { ...optional, value: text },
  /** Deploy can't read it, so it doesn't notice a change in AWS. */
  SelfServicePortal: {
    ...optional,
    value: v.picklist(values.SelfServicePortal),
    default: "enabled",
  },
  /** A Lambda function that decides who can connect. */
  ClientConnectOptions: {
    ...optional,
    value: clientConnect,
    default: { Enabled: false },
  },
  SessionTimeoutHours: {
    ...optional,
    value: v.picklist([8, 10, 12, 24]),
    default: 24,
  },
  ClientLoginBannerOptions: {
    ...optional,
    value: loginBanner,
    default: { Enabled: false },
  },
  /** Whether clients undo a change that someone makes to their routes. */
  ClientRouteEnforcementOptions: {
    ...optional,
    value: routeEnforcement,
    default: { Enforced: false },
  },
  /** Whether people have to connect again after the session, or it is automatic. */
  DisconnectOnSessionTimeout: {
    ...optional,
    value: v.boolean(),
    default: true,
  },
  DevicePostureOptions: {
    ...optional,
    value: devicePosture,
    default: { Enabled: false },
  },
  Tags: { ...optional, value: tagsValue, default: {} },
  DnsName: output,
  SelfServicePortalUrl: output,
  /** The attachment of an endpoint that uses a transit gateway. */
  TransitGatewayAttachmentId: output,
} as const);

/**
 * An endpoint that devices connect to with a VPN client. It takes no
 * connections until a subnet is associated with it, and lets nobody in until it
 * has an authorization rule. Deploy never replaces it, because the clients
 * would need a new configuration.
 *
 * Follows the blueprint `aws/ec2/client-vpn-endpoint` at version 1.1.0.
 */
export const EC2ClientVpnEndpoint = ec2ClientVpnEndpointSchema.defineOperations(
  {
    create: async ({ Tags, ...settings }, context) => {
      const { ClientVpnEndpointId } = await createOnce(context, (ClientToken) =>
        ec2Client().createClientVpnEndpoint({
          ...settings,
          ClientToken,
          TagSpecifications: tagSpecifications(Tags, "client-vpn-endpoint"),
        }),
      );
      if (!ClientVpnEndpointId) {
        throw new Error(
          "EC2 returned no ID for the Client VPN endpoint. Check the endpoints in EC2 before you deploy again.",
        );
      }
      return { ClientVpnEndpointId };
    },

    // The fixed fields are left out, because EC2 can't change them.
    read: async (key, context, params) => {
      const endpoint = await describe(key.ClientVpnEndpointId);
      checkState(
        key.ClientVpnEndpointId,
        endpoint.Status?.Code,
        { changing: ["pending", "deleting"], failed: [] },
        context,
      );
      checkState(
        `the connection handler of ${key.ClientVpnEndpointId}`,
        endpoint.ClientConnectOptions?.Status?.Code,
        { changing: ["applying"], failed: [] },
        context,
      );
      return {
        ...key,
        ...readSettings(endpoint, params),
        Tags: tagsOfList(endpoint.Tags, "Key", "Value"),
        DnsName: endpoint.DnsName,
        SelfServicePortalUrl: endpoint.SelfServicePortalUrl,
        TransitGatewayAttachmentId:
          endpoint.TransitGatewayConfiguration?.TransitGatewayAttachmentId,
      };
    },

    update: async (key, patch, params) => {
      const endpoint = await describe(key.ClientVpnEndpointId);
      const request = changes(endpoint, patch, params);
      if (Object.keys(request).length > 0) {
        try {
          await ec2Client().modifyClientVpnEndpoint({ ...key, ...request });
        } catch (error) {
          throw explainUnsetSettings(
            mapToStandardError(error),
            settingsOfOthers(
              request.ConnectionLogOptions ?? {},
              params.ConnectionLogOptions,
              "ConnectionLogOptions",
            ),
          );
        }
      }
      if ("Tags" in patch) {
        const current = tagsOfList(endpoint.Tags, "Key", "Value");
        await setTags(key.ClientVpnEndpointId, current, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      deleteAndWait(key.ClientVpnEndpointId, context, {
        delete: () => ec2Client().deleteClientVpnEndpoint(key),
        exists: () => isFound(() => describe(key.ClientVpnEndpointId)),
      }),

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      const { Description, VpcId, SecurityGroupIds } = previous;
      const removed = removedMember(
        {
          Description,
          VpcId,
          SecurityGroupIds,
          // Without the log, its other settings mean nothing.
          ...(desired.ConnectionLogOptions?.Enabled && {
            ConnectionLogOptions: previous.ConnectionLogOptions,
          }),
        },
        desired,
      );
      if (removed) {
        return `AWS doesn't document how to remove ${removed} from a Client VPN endpoint. Set the value that you want instead.`;
      }
      return VpcId &&
        desired.VpcId !== VpcId &&
        !isUnknownAfterApply(desired.VpcId) &&
        !desired.SecurityGroupIds
        ? "Set SecurityGroupIds to groups of the new VPC when you change VpcId. AWS doesn't document which groups the endpoint gets otherwise."
        : undefined;
    },

    deriveParams: ({ config }) => {
      const inVpc = isSet(config, "VpcId");
      const groups = isSet(config, "SecurityGroupIds");
      if (isSet(config, "TransitGatewayConfiguration") && (inVpc || groups)) {
        throw new Error(
          "An endpoint that uses a transit gateway can't have VpcId or SecurityGroupIds. Remove them, or remove TransitGatewayConfiguration.",
        );
      }
      if (groups && !inVpc) {
        throw new Error("Set VpcId to the VPC of the security groups.");
      }
      return {};
    },
  },
);

export type EC2ClientVpnEndpointInstance = InstanceType<
  typeof EC2ClientVpnEndpoint
>;

type Params = EC2ClientVpnEndpointUpdateParams;
type Endpoint = Awaited<ReturnType<typeof describe>>;

/** The settings that the create and the update take in the same form. */
const SENT_AS_IS = [
  "ServerCertificateArn",
  "ConnectionLogOptions",
  "VpnPort",
  "Description",
  "SplitTunnel",
  "SelfServicePortal",
  "ClientConnectOptions",
  "SessionTimeoutHours",
  "ClientLoginBannerOptions",
  "ClientRouteEnforcementOptions",
  "DisconnectOnSessionTimeout",
  "DevicePostureOptions",
] as const satisfies (keyof Params & keyof ModifyClientVpnEndpointInput)[];

/** Returns the request for the settings in the patch. */
function changes(
  endpoint: Endpoint,
  patch: Partial<Params>,
  params: Params,
): Omit<ModifyClientVpnEndpointInput, "ClientVpnEndpointId"> {
  // The patch has the default of a setting that config no longer has.
  const wanted = (name: keyof Params) => params[name] ?? patch[name];
  const request: Record<string, unknown> = {};
  for (const name of SENT_AS_IS) {
    if (name in patch) request[name] = wanted(name);
  }
  if ("ConnectionLogOptions" in patch) {
    request.ConnectionLogOptions = withLiveLog(
      endpoint.ConnectionLogOptions,
      params.ConnectionLogOptions,
    );
  }
  const servers = params.DnsServers ?? [];
  // Another attempt must not disconnect the clients again.
  if ("DnsServers" in patch && !sameList(servers, endpoint.DnsServers ?? [])) {
    request.DnsServers = servers.length
      ? { Enabled: true, CustomDnsServers: servers }
      : { Enabled: false };
  }
  // EC2 needs the VPC to check the groups.
  if ("VpcId" in patch || "SecurityGroupIds" in patch) {
    if (params.VpcId) request.VpcId = params.VpcId;
    if (params.SecurityGroupIds) {
      request.SecurityGroupIds = params.SecurityGroupIds;
    }
  }
  return request;
}

/**
 * Adds the live settings of a log that config doesn't set, because AWS doesn't
 * say what an update does to them. The stream is in the live log group, so it
 * doesn't go with another one.
 */
function withLiveLog(
  live: Endpoint["ConnectionLogOptions"],
  log: Params["ConnectionLogOptions"],
): Params["ConnectionLogOptions"] {
  if (!log.Enabled || !live?.Enabled) return log;
  return {
    ...(live.IncludeAuthorizationPolicyContext && {
      IncludeAuthorizationPolicyContext: true,
    }),
    ...(live.CloudwatchLogStream &&
      live.CloudwatchLogGroup === log.CloudwatchLogGroup && {
        CloudwatchLogStream: live.CloudwatchLogStream,
      }),
    ...log,
  };
}

const sameList = (one: readonly string[], other: readonly string[]) =>
  one.length === other.length && one.every((entry, i) => entry === other[i]);

/** Returns the settings of an endpoint in the form that config has. */
function readSettings(
  endpoint: Endpoint,
  params: Params | undefined,
): Partial<Params> {
  const log = endpoint.ConnectionLogOptions;
  const handler = endpoint.ClientConnectOptions;
  const banner = endpoint.ClientLoginBannerOptions;
  const providers = endpoint.DevicePostureOptions?.TrustProviders ?? [];
  // EC2 fills in some settings that have no default here, such as the groups. So
  // deploy compares those only if config has them.
  const withDefault = {
    VpnPort: endpoint.VpnPort ?? 443,
    SplitTunnel: endpoint.SplitTunnel ?? false,
    SessionTimeoutHours: endpoint.SessionTimeoutHours ?? 24,
    DisconnectOnSessionTimeout: endpoint.DisconnectOnSessionTimeout ?? true,
    ClientConnectOptions: handler?.Enabled
      ? { Enabled: true, LambdaFunctionArn: handler.LambdaFunctionArn }
      : { Enabled: false },
    ClientLoginBannerOptions: banner?.Enabled
      ? { Enabled: true, BannerText: banner.BannerText }
      : { Enabled: false },
    ClientRouteEnforcementOptions: {
      Enforced: endpoint.ClientRouteEnforcementOptions?.Enforced ?? false,
    },
    DevicePostureOptions: providers.length
      ? { Enabled: true, TrustProviders: providers }
      : { Enabled: false },
  } as Partial<Params>;
  const live = {
    ...withDefault,
    ServerCertificateArn: endpoint.ServerCertificateArn,
    Description: endpoint.Description,
    VpcId: endpoint.VpcId,
    SecurityGroupIds: endpoint.SecurityGroupIds,
    ConnectionLogOptions: log?.Enabled ? log : { Enabled: false },
  } as Params;
  return {
    ...withDefault,
    ...observedSettings<Params>(
      Object.keys(live) as (keyof Params)[],
      live,
      params,
    ),
    // The clients ask the first server first, so the order counts.
    DnsServers: endpoint.DnsServers ?? [],
  };
}

async function describe(id: string) {
  const endpoint = await readOne("The Client VPN endpoint", async () => {
    const { ClientVpnEndpoints } = await ec2Client().describeClientVpnEndpoints(
      { ClientVpnEndpointIds: [id] },
    );
    return ClientVpnEndpoints;
  });
  if (endpoint.Status?.Code === "deleted") {
    throw new ResourceNotFoundError("The Client VPN endpoint was deleted");
  }
  return endpoint;
}
