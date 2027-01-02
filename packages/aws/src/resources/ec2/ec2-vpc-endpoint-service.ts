// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { ModifyVpcEndpointServiceConfigurationInput } from "@notation/blueprints-aws-ec2";
import { region } from "src/resources/config";
import {
  deleteAndWait,
  listChanges,
  makeChanges,
  refuseRemoval,
  some,
  type Step,
} from "src/resources/ec2/changes";
import { ec2Client } from "src/resources/ec2/client";
import {
  configureNew,
  createdId,
  createOnce,
  readOne,
  readOrMissing,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";

export type EC2VpcEndpointServiceParams = {
  AcceptanceRequired?: boolean;
  AllowedPrincipals?: string[];
  NetworkLoadBalancerArns?: string[];
  GatewayLoadBalancerArns?: string[];
  PrivateDnsName?: string | null;
  SupportedIpAddressTypes?: ("ipv4" | "ipv6")[];
  SupportedRegions?: string[];
  PayerResponsibility?: "ServiceOwner";
  Tags?: Tags;
};

export type EC2VpcEndpointServiceSchema = {
  Key: { ServiceId: string };
  CreateParams: EC2VpcEndpointServiceParams;
  UpdateParams: EC2VpcEndpointServiceParams;
  ReadResult: {
    ServiceName?: string;
    BaseEndpointDnsNames?: string[];
    PrivateDnsNameConfiguration?: {
      State?: string;
      Type?: string;
      Value?: string;
      Name?: string;
    };
  };
};

const ec2VpcEndpointService = resource<EC2VpcEndpointServiceSchema>({
  type: "aws/ec2/EC2VpcEndpointService",
  provider: "@notation/aws/resources/ec2",
  deletes: "the service name that others connect to",
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;
const texts = v.array(v.string());

const ec2VpcEndpointServiceSchema = ec2VpcEndpointService.defineSchema({
  ServiceId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Whether you have to accept each endpoint that connects. */
  AcceptanceRequired: { ...optional, value: v.boolean(), default: true },
  /**
   * The ARNs of the accounts, users and roles that can find the service and
   * connect to it. `*` lets everyone.
   */
  AllowedPrincipals: {
    ...optional,
    value: v.array(
      v.pipe(
        v.string(),
        v.regex(
          /^(\*|arn:.+)$/,
          "Expected an ARN, such as arn:aws:iam::123456789012:root, or *",
        ),
      ),
    ),
    default: [],
  },
  NetworkLoadBalancerArns: { ...optional, value: texts, default: [] },
  GatewayLoadBalancerArns: { ...optional, value: texts, default: [] },
  /** A domain name of yours that leads to the service inside a VPC. */
  PrivateDnsName: {
    ...optional,
    value: v.nullable(v.pipe(v.string(), v.minLength(1))),
    default: null,
  },
  SupportedIpAddressTypes: {
    ...optional,
    value: v.pipe(v.array(v.picklist(["ipv4", "ipv6"])), v.minLength(1)),
  },
  /** The regions of the consumers. */
  SupportedRegions: { ...optional, value: texts },
  /** `ServiceOwner` means that you pay for the endpoints of the consumers. */
  PayerResponsibility: { ...optional, value: v.picklist(["ServiceOwner"]) },
  Tags: { ...optional, value: tagsValue, default: {} },
  /** The name that consumers use for their endpoint. */
  ServiceName: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  BaseEndpointDnsNames: {
    propertyType: "computed",
    presence: "optional",
    value: texts,
  },
  /** The DNS record that proves that you own `PrivateDnsName`. */
  PrivateDnsNameConfiguration: {
    propertyType: "computed",
    presence: "optional",
    value: v.object({
      State: v.optional(v.string()),
      Type: v.optional(v.string()),
      Value: v.optional(v.string()),
      Name: v.optional(v.string()),
    }),
  },
} as const);

/**
 * A service behind your load balancers, which others can use through a VPC
 * endpoint. Deploy manages who can connect, and refuses anyone by default.
 *
 * Follows the blueprint `aws/ec2/vpc-endpoint-service` at version 1.1.0.
 */
export const EC2VpcEndpointService =
  ec2VpcEndpointServiceSchema.defineOperations({
    create: async (params, context) => {
      const ec2 = ec2Client();
      let ServiceId = createdId(context);
      if (!ServiceId) {
        const { ServiceConfiguration } = await createOnce(
          context,
          (ClientToken) =>
            ec2.createVpcEndpointServiceConfiguration({
              AcceptanceRequired: params.AcceptanceRequired ?? true,
              PrivateDnsName: params.PrivateDnsName ?? undefined,
              NetworkLoadBalancerArns: some(
                params.NetworkLoadBalancerArns ?? [],
              ),
              GatewayLoadBalancerArns: some(
                params.GatewayLoadBalancerArns ?? [],
              ),
              SupportedIpAddressTypes: params.SupportedIpAddressTypes,
              SupportedRegions: some(params.SupportedRegions ?? []),
              ClientToken,
              TagSpecifications: tagSpecifications(
                params.Tags,
                "vpc-endpoint-service",
              ),
            }),
        );
        ServiceId = ServiceConfiguration.ServiceId;
      }
      const id = ServiceId;
      const AddAllowedPrincipals = some(params.AllowedPrincipals ?? []);
      await configureNew(id, context, {
        configure: async () => {
          // The payer comes first, so that no consumer pays by mistake.
          if (params.PayerResponsibility) {
            await setPayer(id, params.PayerResponsibility);
          }
          if (AddAllowedPrincipals) {
            await ec2.modifyVpcEndpointServicePermissions({
              ServiceId: id,
              AddAllowedPrincipals,
            });
          }
        },
        delete: () => deleteService(id),
      });
      return { ServiceId: id };
    },

    read: async (key, context, params) => {
      const service = await describe(key.ServiceId);
      checkService(service, context);
      const dns = service.PrivateDnsNameConfiguration;
      return inConfigOrder(
        {
          ...key,
          AcceptanceRequired: service.AcceptanceRequired ?? false,
          AllowedPrincipals: await readPrincipals(key.ServiceId),
          NetworkLoadBalancerArns: service.NetworkLoadBalancerArns ?? [],
          GatewayLoadBalancerArns: service.GatewayLoadBalancerArns ?? [],
          PrivateDnsName: service.PrivateDnsName || null,
          SupportedIpAddressTypes: service.SupportedIpAddressTypes,
          SupportedRegions: regionsOf(service, params?.SupportedRegions),
          PayerResponsibility: service.PayerResponsibility,
          Tags: tagsOfList(service.Tags, "Key", "Value"),
          ServiceName: service.ServiceName,
          BaseEndpointDnsNames: service.BaseEndpointDnsNames,
          PrivateDnsNameConfiguration: dns && {
            State: dns.State,
            Type: dns.Type,
            Value: dns.Value,
            Name: dns.Name,
          },
        },
        params,
        [
          "AllowedPrincipals",
          "NetworkLoadBalancerArns",
          "GatewayLoadBalancerArns",
          "SupportedIpAddressTypes",
          "SupportedRegions",
        ],
      );
    },

    update: async (key, patch, params, _state, context) => {
      const live = await makeChanges(
        key.ServiceId,
        context,
        async (at) => {
          const service = await describe(key.ServiceId);
          checkService(service, at);
          return {
            ...service,
            principals: await readPrincipals(key.ServiceId),
          };
        },
        (service) => nextChange(service, params),
      );
      if ("Tags" in patch) {
        const current = tagsOfList(live.Tags, "Key", "Value");
        await setTags(key.ServiceId, current, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      deleteAndWait(key.ServiceId, context, {
        send: () => deleteService(key.ServiceId),
        read: () => describe(key.ServiceId),
      }),

    rejectChange: refuseRemoval<EC2VpcEndpointServiceParams>(
      "PayerResponsibility",
    ),

    deriveParams: ({ config }) => {
      const has = (value: unknown) =>
        Array.isArray(value) ? value.length > 0 : value !== undefined;
      if (
        has(config.NetworkLoadBalancerArns) ===
        has(config.GatewayLoadBalancerArns)
      ) {
        throw new Error(
          "Set either NetworkLoadBalancerArns or GatewayLoadBalancerArns, with at least one load balancer.",
        );
      }
      return {};
    },
  });

export type EC2VpcEndpointServiceInstance = InstanceType<
  typeof EC2VpcEndpointService
>;

type Service = Awaited<ReturnType<typeof describe>>;

const setPayer = (
  ServiceId: string,
  PayerResponsibility: NonNullable<
    EC2VpcEndpointServiceParams["PayerResponsibility"]
  >,
) =>
  ec2Client().modifyVpcEndpointServicePayerResponsibility({
    ServiceId,
    PayerResponsibility,
  });

/**
 * Returns the next change. Principals that lose access come first, and new ones
 * come last, when the other settings are in place.
 */
function nextChange(
  service: Service & { principals: string[] },
  params: EC2VpcEndpointServiceParams,
): Step | undefined {
  const { ServiceId } = service;
  const principals = listChanges(
    service.principals,
    params.AllowedPrincipals ?? [],
  );
  const permit = (
    name: string,
    request: {
      AddAllowedPrincipals?: string[];
      RemoveAllowedPrincipals?: string[];
    },
  ): Step => ({
    name,
    send: () =>
      ec2Client().modifyVpcEndpointServicePermissions({
        ServiceId,
        ...request,
      }),
  });
  if (principals.removed.length > 0) {
    return permit("principals without access", {
      RemoveAllowedPrincipals: principals.removed,
    });
  }
  const request = configurationChanges(service, params);
  if (Object.values(request).some((value) => value !== undefined)) {
    return {
      name: "settings",
      send: () =>
        ec2Client().modifyVpcEndpointServiceConfiguration({
          ServiceId,
          ...request,
        }),
    };
  }
  const payer = params.PayerResponsibility;
  if (payer && payer !== service.PayerResponsibility) {
    return {
      name: "PayerResponsibility",
      send: () => setPayer(ServiceId, payer),
    };
  }
  if (principals.added.length > 0) {
    return permit("principals with access", {
      AddAllowedPrincipals: principals.added,
    });
  }
  return undefined;
}

function configurationChanges(
  service: Service,
  params: EC2VpcEndpointServiceParams,
): Omit<ModifyVpcEndpointServiceConfigurationInput, "ServiceId"> {
  const network = listChanges(
    service.NetworkLoadBalancerArns ?? [],
    params.NetworkLoadBalancerArns ?? [],
  );
  const gateway = listChanges(
    service.GatewayLoadBalancerArns ?? [],
    params.GatewayLoadBalancerArns ?? [],
  );
  const types = service.SupportedIpAddressTypes ?? [];
  const addresses = listChanges(types, params.SupportedIpAddressTypes ?? types);
  const live = regionsOf(service, params.SupportedRegions);
  const regions = listChanges(live, params.SupportedRegions ?? live);
  const accept = params.AcceptanceRequired ?? true;
  const name = params.PrivateDnsName ?? undefined;
  const liveName = service.PrivateDnsName || undefined;
  return {
    AcceptanceRequired:
      accept === (service.AcceptanceRequired ?? false) ? undefined : accept,
    PrivateDnsName: name === liveName ? undefined : name,
    RemovePrivateDnsName: liveName && !name ? true : undefined,
    AddNetworkLoadBalancerArns: some(network.added),
    RemoveNetworkLoadBalancerArns: some(network.removed),
    AddGatewayLoadBalancerArns: some(gateway.added),
    RemoveGatewayLoadBalancerArns: some(gateway.removed),
    AddSupportedIpAddressTypes: some(addresses.added),
    RemoveSupportedIpAddressTypes: some(addresses.removed),
    AddSupportedRegions: some(regions.added),
    RemoveSupportedRegions: some(regions.removed),
  };
}

/**
 * The regions of the consumers. The blueprint doesn't say whether EC2 adds the
 * region of the service itself, so it only counts if the config has it.
 */
const regionsOf = (service: Service, declared: string[] | undefined) =>
  (service.SupportedRegions ?? []).flatMap(({ Region }) =>
    Region && (Region !== region() || declared?.includes(Region))
      ? [Region]
      : [],
  );

// EC2 writes some states with a small first letter, unlike the blueprint.
const stateOf = ({ ServiceState }: { ServiceState?: string }) =>
  (ServiceState ?? "").toLowerCase();

async function describe(id: string) {
  const service = await readOne("The VPC endpoint service", async () => {
    const { ServiceConfigurations } =
      await ec2Client().describeVpcEndpointServiceConfigurations({
        ServiceIds: [id],
      });
    return ServiceConfigurations;
  });
  if (stateOf(service) === "deleted") {
    throw new ResourceNotFoundError("The VPC endpoint service was deleted");
  }
  return service;
}

const checkService = (
  service: Service,
  context: Parameters<typeof checkState>[3],
) =>
  checkState(
    service.ServiceId,
    stateOf(service),
    { changing: ["pending", "deleting"], failed: ["failed"] },
    context,
  );

async function readPrincipals(ServiceId: string): Promise<string[]> {
  const principals: string[] = [];
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await readOrMissing("The VPC endpoint service", () =>
      ec2Client().describeVpcEndpointServicePermissions({
        ServiceId,
        NextToken,
      }),
    );
    for (const { Principal, PermissionType } of page.AllowedPrincipals ?? []) {
      // Permissions for transit gateway attachments are separate.
      if (Principal && PermissionType !== "transit-gateway-attachment") {
        principals.push(Principal);
      }
    }
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The permissions of the service returned a page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return principals;
}

/** Deletes the service. EC2 reports a refusal inside a successful answer. */
async function deleteService(id: string): Promise<void> {
  const { Unsuccessful } =
    await ec2Client().deleteVpcEndpointServiceConfigurations({
      ServiceIds: [id],
    });
  const failure = Unsuccessful?.[0]?.Error;
  if (!failure || failure.Code?.endsWith(".NotFound")) return;
  throw new Error(
    failure.Code === "ExistingVpcEndpointConnections"
      ? `Endpoints are still connected to ${id}. Reject their connections in EC2 before you delete the service.`
      : `EC2 couldn't delete ${id}: ${failure.Message} (${failure.Code}).`,
  );
}
