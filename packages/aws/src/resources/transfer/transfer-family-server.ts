// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateServerInput,
  DescribeServerOutput,
  UpdateServerInput,
} from "@notation/blueprints-aws-transfer";
import {
  isUnknownAfterApply,
  resource,
  ResourceOperationPendingError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import {
  isSet,
  knownValue,
  refusePlainSecret,
} from "src/resources/utils/config-params";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { removedMember } from "src/resources/utils/removed-member";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { transferFamilyClient } from "./client";
import { roleArn } from "./shared";

const values = (
  await optionalPackage(
    "transfer",
    () => import("@notation/blueprints-aws-transfer/server"),
  )
).values;

const KIND = "TransferFamilyServer";

const id = (prefix: string) =>
  v.pipe(
    v.string(),
    v.regex(
      new RegExp(`^${prefix}-[0-9a-f]{8,17}$`),
      `Expected an ID that starts with ${prefix}-`,
    ),
  );

const banner = v.pipe(
  v.string(),
  v.maxLength(4096),
  v.regex(/^[\x09-\x0D\x20-\x7E]*$/, "Expected ASCII text"),
);

const trigger = v.strictObject({
  WorkflowId: v.pipe(v.string(), v.regex(/^w-[a-z0-9]{17}$/)),
  ExecutionRole: roleArn,
});

const settings = {
  EndpointDetails: v.strictObject({
    VpcId: v.optional(id("vpc")),
    SubnetIds: v.optional(v.pipe(v.array(id("subnet")), v.minLength(1))),
    /** Used only when the server gets its VPC endpoint. */
    SecurityGroupIds: v.optional(v.array(id("sg"))),
    /** One Elastic IP address for each subnet. */
    AddressAllocationIds: v.optional(
      v.pipe(v.array(id("eipalloc")), v.minLength(1), v.maxLength(3)),
    ),
    VpcEndpointId: v.optional(id("vpce")),
  }),
  IdentityProviderDetails: v.strictObject({
    Url: v.optional(v.pipe(v.string(), v.maxLength(255))),
    InvocationRole: v.optional(roleArn),
    DirectoryId: v.optional(
      v.pipe(v.string(), v.regex(/^d-[0-9a-f]{10}$/, "Expected a directory")),
    ),
    Function: v.optional(
      v.pipe(
        v.string(),
        v.maxLength(170),
        v.regex(/^arn:[a-z-]+:lambda:.*$/, "Expected the ARN of a function"),
      ),
    ),
    SftpAuthenticationMethods: v.optional(
      v.picklist(values["IdentityProviderDetails.SftpAuthenticationMethods"]),
    ),
  }),
  ProtocolDetails: v.strictObject({
    PassiveIp: v.optional(v.pipe(v.string(), v.maxLength(15))),
    TlsSessionResumptionMode: v.optional(
      v.picklist(values["ProtocolDetails.TlsSessionResumptionMode"]),
    ),
    SetStatOption: v.optional(
      v.picklist(values["ProtocolDetails.SetStatOption"]),
    ),
    SftpPorts: v.optional(
      v.pipe(
        v.array(
          v.strictObject({
            SftpPort: v.pipe(
              v.number(),
              v.integer(),
              v.minValue(1),
              v.maxValue(65_535),
            ),
            CommunicationMode: v.optional(
              v.picklist(
                values["ProtocolDetails.SftpPorts[].CommunicationMode"],
              ),
            ),
          }),
        ),
        v.minLength(1),
        v.maxLength(3),
      ),
    ),
    As2Transports: v.optional(
      v.pipe(
        v.array(v.picklist(values["ProtocolDetails.As2Transports"])),
        v.length(1),
      ),
    ),
    ProxyConfig: v.optional(
      v.strictObject({
        SftpMode: v.picklist(values["ProtocolDetails.ProxyConfig.SftpMode"]),
      }),
    ),
  }),
  WorkflowDetails: v.strictObject({
    /** The workflow that runs after an upload. */
    OnUpload: v.optional(v.pipe(v.array(trigger), v.maxLength(1))),
    /** The workflow that runs after an upload that broke off. */
    OnPartialUpload: v.optional(v.pipe(v.array(trigger), v.length(1))),
  }),
  S3StorageOptions: v.strictObject({
    DirectoryListingOptimization: v.picklist(
      values["S3StorageOptions.DirectoryListingOptimization"],
    ),
  }),
  StructuredLogDestinations: v.pipe(
    v.array(
      v.pipe(
        v.string(),
        v.regex(/^arn:\S+$/, "Expected the ARN of a log group"),
      ),
    ),
    v.maxLength(1),
  ),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type TransferFamilyServerUpdateParams = {
  EndpointType: (typeof values)["EndpointType"][number];
  Protocols: (typeof values)["Protocols"][number][];
  State?: "ONLINE" | "OFFLINE";
  EndpointDetails?: Setting<"EndpointDetails">;
  IpAddressType?: (typeof values)["IpAddressType"][number];
  IdentityProviderType?: (typeof values)["IdentityProviderType"][number];
  IdentityProviderDetails?: Setting<"IdentityProviderDetails">;
  Certificate?: string;
  HostKey?: string;
  SecurityPolicyName?: string;
  ProtocolDetails?: Setting<"ProtocolDetails">;
  LoggingRole?: string;
  StructuredLogDestinations?: Setting<"StructuredLogDestinations">;
  PreAuthenticationLoginBanner?: string;
  PostAuthenticationLoginBanner?: string;
  WorkflowDetails?: Setting<"WorkflowDetails">;
  S3StorageOptions?: Setting<"S3StorageOptions">;
  Tags?: Tags;
};

export type TransferFamilyServerCreateParams =
  TransferFamilyServerUpdateParams & {
    Domain?: (typeof values)["Domain"][number];
    HostKeyStorageType?: (typeof values)["HostKeyStorageType"][number];
  };

export type TransferFamilyServerSchema = {
  Key: { ServerId: string };
  CreateParams: TransferFamilyServerCreateParams;
  UpdateParams: TransferFamilyServerUpdateParams;
  ReadResult: { Arn: string; HostKeyFingerprint?: string };
};

const transferFamilyServer = resource<TransferFamilyServerSchema>({
  type: "aws/transfer/TransferFamilyServer",
  provider: "@notation/aws/resources/transfer",
  deletes: "users, host keys and the address that clients connect to",
  requireCreateResult: true,
  untested: true,
  // The endpoint of the server uses these.
  blocksDeleteOf: [
    "aws/ec2/EC2Subnet",
    "aws/ec2/EC2SecurityGroup",
    "aws/ec2/EC2ElasticIp",
  ],
});

const fixedParam = (name: string) => () =>
  `AWS uses ${name} only when it creates the server, and a new server would lose the users, the host keys and the address of this one. Set ${name} back, or declare another server with its own ID.`;

const optional = { propertyType: "param", presence: "optional" } as const;
const required = { propertyType: "param", presence: "required" } as const;

const transferFamilyServerSchema = transferFamilyServer.defineSchema({
  ServerId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** `PUBLIC`, or `VPC` for an endpoint in your own network. */
  EndpointType: { ...required, value: v.picklist(values.EndpointType) },
  /** FTP, FTPS and AS2 need an `EndpointType` of `VPC`. */
  Protocols: {
    ...required,
    value: v.pipe(v.array(v.picklist(values.Protocols)), v.minLength(1)),
  },
  /** A server that is offline takes no connections, but still costs money. */
  State: {
    ...optional,
    value: v.picklist(["ONLINE", "OFFLINE"]),
    default: "ONLINE",
  },
  /** Whether the files are in S3 or EFS. */
  Domain: {
    ...optional,
    immutable: true,
    value: v.picklist(values.Domain),
    rejectReplace: fixedParam("Domain"),
  },
  EndpointDetails: { ...optional, value: settings.EndpointDetails },
  IpAddressType: {
    ...optional,
    value: v.picklist(values.IpAddressType),
    default: "IPV4",
  },
  /** What knows the users. AWS doesn't move users to another provider. */
  IdentityProviderType: {
    ...optional,
    value: v.picklist(values.IdentityProviderType),
    default: "SERVICE_MANAGED",
  },
  IdentityProviderDetails: {
    ...optional,
    value: settings.IdentityProviderDetails,
  },
  /** The ARN of an ACM certificate. FTPS needs it. */
  Certificate: { ...optional, value: v.pipe(v.string(), v.maxLength(1600)) },
  /**
   * The private key that identifies the server to SFTP clients, as a credential.
   * AWS makes one if it is left out. Clients that know the old key refuse a
   * server with another one.
   */
  HostKey: { ...optional, sensitive: true, value: v.string() },
  /** Where AWS keeps the first host key. */
  HostKeyStorageType: {
    ...optional,
    immutable: true,
    value: v.picklist(values.HostKeyStorageType),
    rejectReplace: fixedParam("HostKeyStorageType"),
  },
  SecurityPolicyName: {
    ...optional,
    value: v.pipe(
      v.string(),
      v.maxLength(100),
      v.regex(
        /^Transfer[A-Za-z0-9]*SecurityPolicy-[A-Za-z0-9-]+$/,
        "Expected a policy such as TransferSecurityPolicy-2024-01",
      ),
    ),
  },
  ProtocolDetails: { ...optional, value: settings.ProtocolDetails },
  LoggingRole: { ...optional, value: roleArn },
  /** The log group for structured logs. */
  StructuredLogDestinations: {
    ...optional,
    value: settings.StructuredLogDestinations,
    default: [],
  },
  PreAuthenticationLoginBanner: { ...optional, value: banner },
  PostAuthenticationLoginBanner: { ...optional, value: banner },
  WorkflowDetails: { ...optional, value: settings.WorkflowDetails },
  S3StorageOptions: { ...optional, value: settings.S3StorageOptions },
  Tags: {
    ...optional,
    value: v.pipe(v.record(v.string(), v.string()), v.maxEntries(50)),
    default: {},
  },
  Arn: { propertyType: "computed", presence: "required", value: v.string() },
  /** The SHA-256 fingerprint of the host key, in Base64. */
  HostKeyFingerprint: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/** The settings that deploy compares only in the parts that config has. */
const OBSERVED = [
  "EndpointType",
  "Protocols",
  "EndpointDetails",
  "IdentityProviderDetails",
  "Certificate",
  "SecurityPolicyName",
  "ProtocolDetails",
  "LoggingRole",
  "PreAuthenticationLoginBanner",
  "PostAuthenticationLoginBanner",
  "S3StorageOptions",
] as const;

/**
 * Untested. Replacement is disabled. An endpoint for SFTP, FTPS, FTP or AS2 in
 * front of S3 or EFS. A change that AWS only makes to a server that is offline
 * stops the server and starts it again, which ends the connections of clients.
 *
 * Follows the blueprint `aws/transfer/server` at version 1.0.0.
 */
export const TransferFamilyServer = refuseCredentials(
  transferFamilyServerSchema.defineOperations({
    create: async (params, context) => {
      const ServerId = createdKey(context) ?? (await createServer(params));
      // AWS takes Elastic IP addresses only for a server that is offline, and
      // starts each new server.
      await finishLongCreate(KIND, ServerId, context, async (created) => {
        // A read might not find a new server at first.
        if (
          Number(created.tries) <= 3 &&
          !(await orMissing(describe(ServerId)))
        ) {
          throw waiting(`AWS to find the new server ${ServerId}`, created);
        }
        const { EndpointDetails } = params;
        await converge(ServerId, { EndpointDetails }, params, created);
      });
      return { ServerId };
    },

    // Domain and HostKeyStorageType can't change, and AWS never returns HostKey.
    read: async ({ ServerId }, context, params) => {
      checkCreated(KIND, ServerId);
      const live = await describe(ServerId);
      checkSettled(live, context);
      return {
        ServerId,
        ...observedSettings(OBSERVED, settingsOf(live, params), params),
        ...(params?.WorkflowDetails && {
          WorkflowDetails: inConfigForm(
            params.WorkflowDetails,
            workflowsOf(live, params.WorkflowDetails),
          ) as Setting<"WorkflowDetails">,
        }),
        State: observedState(live.State, params?.State),
        IpAddressType: live.IpAddressType ?? "IPV4",
        IdentityProviderType: live.IdentityProviderType ?? "SERVICE_MANAGED",
        StructuredLogDestinations: live.StructuredLogDestinations ?? [],
        Tags: tagsOfList(live.Tags, "Key", "Value"),
        Arn: live.Arn!,
        HostKeyFingerprint: live.HostKeyFingerprint,
      };
    },

    update: async ({ ServerId }, patch, params, _state, context) =>
      keepContext(context, async () => {
        await converge(ServerId, patch, params, context);
        if ("Tags" in patch) await setTags(ServerId, params.Tags ?? {});
      }),

    delete: async ({ ServerId }, _state, context) =>
      keepContext(context, async () => {
        if (!(await orMissing(describe(ServerId)))) return;
        if (!context?.deleted) {
          await remove(() => transferFamilyClient().deleteServer({ ServerId }));
        }
        throw waiting(`AWS to delete the server ${ServerId}`, context, {
          deleted: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing the server would delete its users and host keys, and clients couldn't connect to its address any more.";
      }
      if (!desired) return undefined;
      return (
        rejectEndpointChange(previous, desired) ?? removal(previous, desired)
      );
    },

    deriveParams: ({ config }) => {
      refusePlainSecret(config, "HostKey");
      checkEndpoint(config);
      checkIdentityProvider(config);
      return {};
    },
  }),
  { allowed: ["HostKey"], reason: "Only HostKey takes one." },
);

export type TransferFamilyServerInstance = InstanceType<
  typeof TransferFamilyServer
>;

type Params = TransferFamilyServerUpdateParams;
type Live = NonNullable<DescribeServerOutput["Server"]>;
type Context = ResourceOperationContext | undefined;
type Request = Omit<UpdateServerInput, "ServerId">;

const DETAILS = {
  API_GATEWAY: "Url",
  AWS_DIRECTORY_SERVICE: "DirectoryId",
  AWS_LAMBDA: "Function",
} as const;

function checkEndpoint(config: Partial<Params>): void {
  const type = knownValue(config, "EndpointType");
  if (type === undefined) return;
  const given = isSet(config, "EndpointDetails");
  const details = knownValue(config, "EndpointDetails");
  if (type === "PUBLIC" && given) {
    throw new Error(
      "A server with the EndpointType PUBLIC has no EndpointDetails.",
    );
  }
  if (type === "PUBLIC" || (given && details === undefined)) return;
  const names = Object.keys(details ?? {});
  const needed = type === "VPC" ? ["VpcId", "SubnetIds"] : ["VpcEndpointId"];
  const missing = needed.find((name) => !names.includes(name));
  if (missing) {
    throw new Error(
      `A server with the EndpointType ${type} needs ${missing} in EndpointDetails.`,
    );
  }
  const other = names.find((name) =>
    type === "VPC" ? name === "VpcEndpointId" : !needed.includes(name),
  );
  if (other) {
    throw new Error(
      `A server with the EndpointType ${type} can't have ${other} in EndpointDetails.`,
    );
  }
  const { AddressAllocationIds: addresses, SubnetIds: subnets } = details!;
  if (
    Array.isArray(addresses) &&
    Array.isArray(subnets) &&
    addresses.length !== subnets.length
  ) {
    throw new Error(
      "AddressAllocationIds needs one Elastic IP address for each of the SubnetIds.",
    );
  }
}

function checkIdentityProvider(config: Partial<Params>): void {
  const type = isSet(config, "IdentityProviderType")
    ? knownValue(config, "IdentityProviderType")
    : "SERVICE_MANAGED";
  if (type === undefined) return;
  const given = isSet(config, "IdentityProviderDetails");
  const details = knownValue(config, "IdentityProviderDetails");
  if (type === "SERVICE_MANAGED") {
    if (!given) return;
    throw new Error(
      "IdentityProviderDetails needs an IdentityProviderType other than SERVICE_MANAGED.",
    );
  }
  if (given && details === undefined) return;
  const needed = DETAILS[type];
  if (!details || !(needed in details)) {
    throw new Error(
      `The IdentityProviderType ${type} needs ${needed} in IdentityProviderDetails.`,
    );
  }
}

const serverType = (params: Pick<Params, "IdentityProviderType">) =>
  params.IdentityProviderType ?? "SERVICE_MANAGED";

/** Why deploy can't change where the server is. */
function rejectEndpointChange(
  previous: Partial<Params>,
  desired: Partial<Params>,
): string | undefined {
  const before = previous.EndpointDetails;
  const after = desired.EndpointDetails;
  if (isUnknownAfterApply(after) || isUnknownAfterApply(desired.EndpointType)) {
    return undefined;
  }
  const differs = (name: keyof Setting<"EndpointDetails">) =>
    !isUnknownAfterApply(after?.[name]) &&
    !sameValue(before?.[name], after?.[name]);
  if (before?.AddressAllocationIds) {
    if (after?.AddressAllocationIds === undefined) {
      return "AWS doesn't say how to remove AddressAllocationIds from a server. Keep them, or declare another server with its own ID.";
    }
    if (differs("SubnetIds")) {
      return "AWS doesn't say how to change the subnets of a server that has Elastic IP addresses. Declare another server with its own ID.";
    }
  }
  if (previous.EndpointType !== "VPC" || desired.EndpointType !== "VPC") {
    return undefined;
  }
  if (differs("SecurityGroupIds")) {
    return "AWS takes SecurityGroupIds only when the server gets its VPC endpoint. Set them back, and change the rules of these groups, or the groups of the VPC endpoint in EC2.";
  }
  return differs("VpcId")
    ? "Deploy can't move a server to another VPC, because it couldn't choose the security groups there. Declare another server with its own ID."
    : undefined;
}

/** Why deploy can't remove a setting from the config. */
function removal(
  previous: Partial<Params>,
  desired: Partial<Params>,
): string | undefined {
  const names = OBSERVED.filter(
    (name) =>
      !(
        name === "EndpointDetails" &&
        previous.EndpointType !== desired.EndpointType
      ) &&
      !(
        name === "IdentityProviderDetails" &&
        serverType(previous) !== serverType(desired)
      ),
  );
  const workflow = "WorkflowDetails.OnPartialUpload";
  const removed =
    names
      .map((name) => removedMember(previous[name], desired[name], name))
      .find(Boolean) ??
    (isUnknownAfterApply(desired.WorkflowDetails)
      ? undefined
      : removedMember(
          previous.WorkflowDetails?.OnPartialUpload,
          desired.WorkflowDetails?.OnPartialUpload,
          workflow,
        ));
  return removed
    ? `AWS doesn't say how to remove ${removed} from a server. Set it to the value that you want instead of removing it.`
    : undefined;
}

async function describe(ServerId: string): Promise<Live> {
  const { Server } = await readOrMissing(KIND, () =>
    transferFamilyClient().describeServer({ ServerId }),
  );
  return Server as Live;
}

function checkSettled({ ServerId, State }: Live, context: Context): void {
  if (State === "STARTING" || State === "STOPPING") {
    throw waiting(`the server ${ServerId}, which is ${State}`, context);
  }
}

/**
 * After a failed start or stop, returns the state that config doesn't have, so
 * that the next deploy tries again.
 */
function observedState(
  live: Live["State"],
  wanted: Params["State"] = "ONLINE",
): "ONLINE" | "OFFLINE" {
  if (live === "ONLINE" || live === "OFFLINE") return live;
  return wanted === "ONLINE" ? "OFFLINE" : "ONLINE";
}

const settingsOf = (live: Live, params: Partial<Params> | undefined) =>
  ({
    ...live,
    EndpointDetails: {
      ...live.EndpointDetails,
      // AWS never returns the groups.
      SecurityGroupIds: params?.EndpointDetails?.SecurityGroupIds,
    },
  }) as Partial<Params> as Params;

/**
 * Leaves out a workflow for partial uploads that config doesn't set. AWS doesn't
 * say how to remove it, so deploy would try to correct it each time.
 */
function workflowsOf(
  { WorkflowDetails }: Live,
  wanted: Setting<"WorkflowDetails">,
): Live["WorkflowDetails"] {
  return wanted.OnPartialUpload
    ? WorkflowDetails
    : { ...WorkflowDetails, OnPartialUpload: undefined };
}

async function createServer(
  params: TransferFamilyServerCreateParams,
): Promise<string> {
  const { State: _state, Tags, EndpointDetails, ...rest } = params;
  const { AddressAllocationIds: _addresses, ...details } =
    EndpointDetails ?? {};
  let output;
  try {
    output = await transferFamilyClient().createServer({
      ...rest,
      StructuredLogDestinations: rest.StructuredLogDestinations?.length
        ? rest.StructuredLogDestinations
        : undefined,
      EndpointDetails: EndpointDetails && details,
      Tags: tagList(Tags, "Key", "Value"),
    } satisfies CreateServerInput);
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "already exists") throw error;
    throw mapToStandardCreateError(error, { known });
  }
  if (!output.ServerId) {
    throw new Error(
      "AWS returned no ID for the new server. Check AWS Transfer Family before you deploy again, because a server costs money.",
    );
  }
  return output.ServerId;
}

type Step = { name: string; offline: boolean; request: Request };

/** Adds the live members that config leaves out, because AWS might reset them. */
const merged = <T extends object>(live: object | undefined, wanted: T): T => ({
  ...Object.fromEntries(
    Object.entries(live ?? {}).filter(
      ([, value]) =>
        value != null && !(Array.isArray(value) && value.length === 0),
    ),
  ),
  ...wanted,
});

const isFips = (policy: string | undefined) => /FIPS/.test(policy ?? "");

/** The requests that make the live server equal to config, in order. */
function steps(live: Live, patch: object, params: Params): Step[] {
  const observed = observedSettings(OBSERVED, settingsOf(live, params), params);
  const changed = (name: (typeof OBSERVED)[number]) =>
    name in patch &&
    params[name] !== undefined &&
    !sameValue(observed[name], params[name]);
  const request: Request = {};
  let offline = false;

  for (const name of [
    "Protocols",
    "Certificate",
    "LoggingRole",
    "PreAuthenticationLoginBanner",
    "PostAuthenticationLoginBanner",
    "S3StorageOptions",
  ] as const) {
    if (changed(name)) Object.assign(request, { [name]: params[name] });
  }
  if (changed("SecurityPolicyName")) {
    request.SecurityPolicyName = params.SecurityPolicyName;
    offline ||=
      isFips(live.SecurityPolicyName) !== isFips(params.SecurityPolicyName);
  }
  if (changed("ProtocolDetails")) {
    request.ProtocolDetails = merged(
      live.ProtocolDetails,
      params.ProtocolDetails!,
    );
    offline ||=
      params.ProtocolDetails!.SftpPorts !== undefined &&
      !sameValue(
        observed.ProtocolDetails?.SftpPorts,
        params.ProtocolDetails!.SftpPorts,
      );
  }

  const ipAddressType = params.IpAddressType ?? "IPV4";
  if ((live.IpAddressType ?? "IPV4") !== ipAddressType) {
    if ("IpAddressType" in patch) {
      request.IpAddressType = ipAddressType;
      offline = true;
    }
  }

  const providerChanged =
    "IdentityProviderType" in patch && serverType(live) !== serverType(params);
  if (providerChanged || changed("IdentityProviderDetails")) {
    request.IdentityProviderType = serverType(params);
    request.IdentityProviderDetails =
      params.IdentityProviderDetails &&
      (providerChanged
        ? params.IdentityProviderDetails
        : merged(live.IdentityProviderDetails, params.IdentityProviderDetails));
  }

  const logs = params.StructuredLogDestinations ?? [];
  if (
    "StructuredLogDestinations" in patch &&
    !sameValue(live.StructuredLogDestinations ?? [], logs)
  ) {
    request.StructuredLogDestinations = logs;
  }
  if ("WorkflowDetails" in patch) {
    const wanted = params.WorkflowDetails ?? {};
    const current = live.WorkflowDetails;
    if (inConfigForm(wanted, workflowsOf(live, wanted)) !== wanted) {
      request.WorkflowDetails = {
        // An empty list detaches the workflow.
        OnUpload: wanted.OnUpload ?? [],
        OnPartialUpload:
          wanted.OnPartialUpload ??
          (current?.OnPartialUpload?.length
            ? current.OnPartialUpload
            : undefined),
      } as Request["WorkflowDetails"];
    }
  }
  // Only a new value is in the patch, because the state has no value.
  const { HostKey } = patch as Partial<Params>;
  if (HostKey !== undefined) request.HostKey = HostKey;

  const endpoint = params.EndpointDetails;
  const {
    AddressAllocationIds: addresses,
    SecurityGroupIds,
    ...place
  } = endpoint ?? {};
  const typeChanged = changed("EndpointType");
  if (
    typeChanged ||
    (changed("EndpointDetails") &&
      (["VpcId", "SubnetIds", "VpcEndpointId"] as const).some(
        (name) =>
          place[name] !== undefined &&
          !sameValue(observed.EndpointDetails?.[name], place[name]),
      ))
  ) {
    // The read hides addresses that config doesn't set, so `rejectChange` can't
    // refuse this.
    if (live.EndpointDetails?.AddressAllocationIds?.length) {
      throw new Error(
        `The server ${live.ServerId} has Elastic IP addresses, and AWS doesn't say whether it keeps them when the endpoint changes. Deploy changed nothing. Set EndpointType and EndpointDetails to what the server has, or declare another server with its own ID. If no client needs the addresses, remove them from the server in AWS Transfer Family and deploy again.`,
      );
    }
    request.EndpointType = params.EndpointType;
    request.EndpointDetails = endpoint && {
      ...place,
      // AWS refuses the groups for a server that has a VPC endpoint.
      ...(typeChanged && SecurityGroupIds && { SecurityGroupIds }),
    };
    offline = true;
  }

  const list: Step[] = [];
  if (Object.keys(request).length > 0) {
    list.push({ name: "settings", offline, request });
  }
  // The server needs its subnets first.
  if (
    "EndpointDetails" in patch &&
    addresses &&
    !sameValue(observed.EndpointDetails?.AddressAllocationIds, addresses)
  ) {
    list.push({
      name: "addresses",
      offline: true,
      request: {
        EndpointDetails: { ...place, AddressAllocationIds: addresses },
      },
    });
  }
  return list;
}

/** How often AWS can refuse an update while it changes the VPC endpoint. */
const CONFLICTS = 12;

/**
 * Makes one attempt to bring the server to its config: stops it if a change
 * needs that, makes the changes, and then brings it to its `State`. The context
 * has what earlier attempts did, and each call is made once.
 */
async function converge(
  ServerId: string,
  patch: object,
  params: Params,
  context: Context,
): Promise<void> {
  const transfer = transferFamilyClient();
  const wanted = params.State ?? "ONLINE";
  const live = await describe(ServerId);
  checkSettled(live, context);

  const made = (context?.made ?? []) as string[];
  const [step] = steps(live, patch, params).filter(
    ({ name }) => !made.includes(name),
  );
  // A server that couldn't start is offline too.
  const offline = live.State === "OFFLINE" || live.State === "START_FAILED";
  if (step?.offline && !offline) {
    await stop(live, context);
  }
  if (step) {
    try {
      await transfer.updateServer({ ServerId, ...step.request });
    } catch (error) {
      throw await updateError(error, ServerId, wanted, context);
    }
    throw waiting(`AWS to update the server ${ServerId}`, context, {
      made: [...made, step.name],
    });
  }

  if (live.State === wanted) return;
  if (wanted === "OFFLINE") await stop(live, context);
  if (live.State === "START_FAILED" && context?.started) {
    throw new Error(
      `AWS couldn't start the server ${ServerId}. Check its settings in AWS Transfer Family, then deploy again.`,
    );
  }
  if (!context?.started) {
    await change(() => transfer.startServer({ ServerId }));
  }
  throw waiting(`AWS to start the server ${ServerId}`, context, {
    started: true,
  });
}

/** Stops the server once, and always throws: to wait, or if the stop failed. */
async function stop(
  { ServerId, State }: Live,
  context: Context,
): Promise<never> {
  if (State === "STOP_FAILED" && context?.stopped) {
    throw new Error(
      `AWS couldn't stop the server ${ServerId}. Check it in AWS Transfer Family, then deploy again.`,
    );
  }
  if (!context?.stopped) {
    await change(() =>
      transferFamilyClient().stopServer({ ServerId: ServerId! }),
    );
  }
  throw waiting(`AWS to stop the server ${ServerId}`, context, {
    stopped: true,
  });
}

/** Starts a server that deploy stopped for a change that AWS then refused. */
async function updateError(
  error: unknown,
  ServerId: string,
  wanted: "ONLINE" | "OFFLINE",
  context: Context,
): Promise<unknown> {
  const known = matchError(error);
  const conflicts = Number(context?.conflicts ?? 0);
  if (known?.code === "ConflictException" && conflicts < CONFLICTS) {
    return waiting(`the VPC endpoint of the server ${ServerId}`, context, {
      conflicts: conflicts + 1,
    });
  }
  const failure = mapToStandardError(error, { known });
  if (
    ResourceOperationPendingError.is(failure) ||
    !context?.stopped ||
    wanted !== "ONLINE"
  ) {
    return failure;
  }
  try {
    await transferFamilyClient().startServer({ ServerId });
  } catch {
    return new Error(
      `AWS refused to update the server ${ServerId}: ${(error as Error).message} Deploy had stopped the server for this change and couldn't start it again, so it is offline. Start it in AWS Transfer Family.`,
      { cause: error },
    );
  }
  return failure;
}

async function setTags(ServerId: string, wanted: Tags): Promise<void> {
  const transfer = transferFamilyClient();
  const live = await describe(ServerId);
  const Arn = tagTarget(live.Arn, "Arn");
  await change(() =>
    replaceTags(tagsOfList(live.Tags, "Key", "Value"), wanted, {
      untag: (TagKeys) => transfer.untagResource({ Arn, TagKeys }),
      tag: (tags) =>
        transfer.tagResource({
          Arn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
