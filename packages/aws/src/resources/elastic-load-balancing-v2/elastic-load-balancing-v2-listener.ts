// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeListenersOutput } from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { optionalPackage } from "src/resources/utils/optional-package";
import { findEntry } from "src/resources/utils/find-entry";
import { tagList } from "src/resources/utils/tags";
import {
  actionsToSend,
  actionsValue,
  checkOidc,
  compact,
  observedActions,
  observedOidcSecret,
  type Actions,
} from "./actions";
import { elasticLoadBalancingV2Client } from "./client";
import { ElasticLoadBalancingV2LoadBalancer } from "./elastic-load-balancing-v2-load-balancer";
import { ElasticLoadBalancingV2TargetGroup } from "./elastic-load-balancing-v2-target-group";
import {
  attributeList,
  attributesValue,
  change,
  changedAttributes,
  configureNew,
  createdArn,
  createError,
  observedAttributes,
  onlyArn,
  readAttributes,
  readOrMissing,
  readTags,
  rejectAttributeRemoval,
  remove,
  removedParam,
  setTags,
  type Attributes,
} from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing-v2",
    () => import("@notation/blueprints-aws-elastic-load-balancing-v2/listener"),
  )
).values;

const NAME = "ElasticLoadBalancingV2Listener";

export type ElasticLoadBalancingV2ListenerKey = {
  ListenerArn: string;
};

export type ElasticLoadBalancingV2ListenerUpdateParams = {
  Protocol?: (typeof values)["Protocol"][number];
  Port?: number;
  SslPolicy?: string;
  Certificates?: v.InferOutput<
    (typeof elasticLoadBalancingV2ListenerItems)["Certificates"]["value"]
  >;
  DefaultActions: Actions;
  /**
   * The client secret of an `authenticate-oidc` action. Pass a credential, such
   * as the `credentials.value` of a secret. Plain text is refused.
   */
  OidcClientSecret?: string;
  AlpnPolicy?: Array<string>;
  MutualAuthentication?: v.InferOutput<
    (typeof elasticLoadBalancingV2ListenerItems)["MutualAuthentication"]["value"]
  >;
  /**
   * The attributes to set, such as `tcp.idle_timeout.seconds`. Deploy leaves
   * every other attribute as it is.
   */
  Attributes?: Attributes;
  Tags?: Record<string, string>;
};

export type ElasticLoadBalancingV2ListenerCreateParams =
  ElasticLoadBalancingV2ListenerUpdateParams & { LoadBalancerArn: string };

export type ElasticLoadBalancingV2ListenerReadResult = {};

export type ElasticLoadBalancingV2ListenerSchema = {
  Key: ElasticLoadBalancingV2ListenerKey;
  CreateParams: ElasticLoadBalancingV2ListenerCreateParams;
  UpdateParams: ElasticLoadBalancingV2ListenerUpdateParams;
  ReadResult: ElasticLoadBalancingV2ListenerReadResult;
};

const elasticLoadBalancingV2Listener =
  resource<ElasticLoadBalancingV2ListenerSchema>({
    type: "aws/elastic-load-balancing-v2/ElasticLoadBalancingV2Listener",
    provider: "@notation/aws/resources/elastic-load-balancing-v2",
    deletes: "listener rules",
    untested: true,
    readLagsCreate: true,
    blocksDeleteOf: [
      ElasticLoadBalancingV2LoadBalancer.type,
      ElasticLoadBalancingV2TargetGroup.type,
    ],
  });

const elasticLoadBalancingV2ListenerItems = {
  /** The Amazon Resource Name (ARN) of the listener. */
  ListenerArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The Amazon Resource Name (ARN) of the load balancer. */
  LoadBalancerArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The protocol for connections from clients to the load balancer. */
  Protocol: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.Protocol),
  },
  /**
   * The port on which the load balancer is listening.
   *
   * Constraint: 1 to 65535
   */
  Port: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /** [HTTPS and TLS listeners] The security policy that defines which protocols and ciphers are supported. */
  SslPolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** [HTTPS and TLS listeners] The default certificate for the listener. */
  Certificates: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /** The Amazon Resource Name (ARN) of the certificate. */
        CertificateArn: v.optional(v.string()),
      }),
    ),
  },
  /** The actions for the default rule. */
  DefaultActions: {
    propertyType: "param",
    presence: "required",
    value: actionsValue,
  },
  /** The client secret of an `authenticate-oidc` action, as a credential. */
  OidcClientSecret: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.string(),
  },
  /** The attributes to set, by key. Deploy leaves every other one as it is. */
  Attributes: {
    propertyType: "param",
    presence: "optional",
    value: attributesValue,
  },
  /** [TLS listeners] The name of the Application-Layer Protocol Negotiation (ALPN) policy. */
  AlpnPolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /**
   * The tags to assign to the listener.
   *
   * Constraint: at least 1 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** [HTTPS and TLS listeners] The mutual authentication configuration information. */
  MutualAuthentication: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** The client certificate handling method. */
      Mode: v.optional(v.string()),
      /** The Amazon Resource Name (ARN) of the trust store. */
      TrustStoreArn: v.optional(v.string()),
      /** Indicates whether expired client certificates are ignored. */
      IgnoreClientCertificateExpiry: v.optional(v.boolean()),
      /** Indicates whether trust store CA certificate names are advertised. */
      AdvertiseTrustStoreCaNames: v.optional(
        v.picklist(values["MutualAuthentication.AdvertiseTrustStoreCaNames"]),
      ),
      /**
       * [Network Load Balancers] The client certificate identity filters.
       *
       * Constraint: 0 to 100 entries
       */
      ClientCertificateIdentityFilters: v.optional(
        v.array(
          v.object({
            /** The client certificate field to match. */
            Field: v.picklist(
              values[
                "MutualAuthentication.ClientCertificateIdentityFilters[].Field"
              ],
            ),
            /** The action to take when the client certificate matches the filter. */
            Action: v.picklist(
              values[
                "MutualAuthentication.ClientCertificateIdentityFilters[].Action"
              ],
            ),
            /** The match type. */
            MatchType: v.picklist(
              values[
                "MutualAuthentication.ClientCertificateIdentityFilters[].MatchType"
              ],
            ),
            /**
             * The value to match.
             *
             * Constraint: 1 to 256 characters
             */
            Value: v.string(),
          }),
        ),
      ),
    }),
  },
} as const;

const KEPT = {
  Protocol: "Set another protocol instead.",
  Port: "Set another port instead.",
  SslPolicy: "Set another policy instead.",
  Certificates: "Set another certificate instead.",
  AlpnPolicy: "Set another policy instead.",
  MutualAuthentication: "Set its Mode to off instead.",
} as const;

const KEPT_NAMES = Object.keys(KEPT) as (keyof typeof KEPT)[];

const keptMessage = (param: keyof typeof KEPT) =>
  `AWS keeps ${param === "Certificates" ? "the default certificate" : param} when an update leaves it out. ${KEPT[param]}`;

/**
 * Untested. Replacement is disabled. Protocol, port, and default routing
 * actions for incoming load balancer connections. Deploy looks for a resource
 * with the same LoadBalancerArn and Port before it creates one, and refuses to
 * take it over. If someone else creates it between the search and the create,
 * with the same settings, AWS returns theirs and deploy takes it over.
 *
 * Follows the blueprint `aws/elastic-load-balancing-v2/listener` at version 1.0.0.
 */
export const ElasticLoadBalancingV2Listener = elasticLoadBalancingV2Listener
  .defineSchema(elasticLoadBalancingV2ListenerItems)
  .defineOperations({
    create: async (params, context) => {
      const ListenerArn =
        createdArn(context) ?? (await createListener(params, context));
      const { Attributes } = params;
      if (Attributes && Object.keys(Attributes).length > 0) {
        const client = elasticLoadBalancingV2Client();
        await configureNew(ListenerArn, context, {
          configure: () =>
            client.modifyListenerAttributes({
              ListenerArn,
              Attributes: attributeList(Attributes),
            }),
          delete: () => client.deleteListener({ ListenerArn }),
        });
      }
      return { ListenerArn };
    },

    read: async (key, _context, params) => {
      const live = await describe(key);
      return {
        ...key,
        Protocol: live.Protocol,
        Port: live.Port,
        SslPolicy: live.SslPolicy,
        Certificates: live.Certificates?.map(({ CertificateArn }) => ({
          CertificateArn,
        })),
        DefaultActions: observedActions(
          live.DefaultActions,
          params?.DefaultActions,
        ),
        OidcClientSecret: observedOidcSecret(
          live.DefaultActions,
          params?.OidcClientSecret,
        ),
        AlpnPolicy: live.AlpnPolicy,
        MutualAuthentication: observedMutualAuthentication(
          live.MutualAuthentication,
          params?.MutualAuthentication,
        ),
        ...(params?.Attributes && {
          Attributes: observedAttributes(
            await liveAttributes(key),
            params.Attributes,
          ),
        }),
        Tags: await readTags(NAME, key.ListenerArn),
      };
    },

    update: async (key, patch, params) => {
      const kept = KEPT_NAMES.find(
        (name) => name in patch && params[name] === undefined,
      );
      if (kept) throw new Error(keptMessage(kept));
      const client = elasticLoadBalancingV2Client();
      const newActions =
        "DefaultActions" in patch || "OidcClientSecret" in patch;
      if (newActions || KEPT_NAMES.some((name) => name in patch)) {
        await change(() =>
          client.modifyListener({
            ...key,
            Port: params.Port,
            Protocol: params.Protocol,
            SslPolicy: params.SslPolicy,
            Certificates: params.Certificates,
            DefaultActions: newActions
              ? actionsToSend(params.DefaultActions, params.OidcClientSecret)
              : undefined,
            AlpnPolicy: params.AlpnPolicy,
            MutualAuthentication: params.MutualAuthentication,
          }),
        );
      }
      if ("Attributes" in patch) {
        const { Attributes = {} } = params;
        const changed = changedAttributes(
          await liveAttributes(key),
          Attributes,
        );
        // AWS doesn't say that it keeps an attribute that the call leaves out,
        // so the call has every one that the config sets.
        if (Object.keys(changed).length > 0) {
          await change(() =>
            client.modifyListenerAttributes({
              ...key,
              Attributes: attributeList(Attributes),
            }),
          );
        }
      }
      if ("Tags" in patch) {
        await setTags(NAME, key.ListenerArn, params.Tags ?? {});
      }
    },

    delete: ({ ListenerArn }) =>
      remove(() =>
        elasticLoadBalancingV2Client().deleteListener({ ListenerArn }),
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete its listener rules.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const kept = removedParam(previous, desired, KEPT_NAMES);
      if (kept) return keptMessage(kept);
      if (
        (previous.Protocol === "QUIC" || previous.Protocol === "TCP_QUIC") &&
        previous.Port !== desired.Port
      ) {
        return `AWS can't change the port of a ${previous.Protocol} listener. Declare another listener instead.`;
      }
      return rejectAttributeRemoval(previous, desired);
    },

    deriveParams: ({ config }) => {
      checkOidc(config, () => config.DefaultActions);
      return {};
    },
  });

export type ElasticLoadBalancingV2ListenerInstance = InstanceType<
  typeof ElasticLoadBalancingV2Listener
>;

type Params = ElasticLoadBalancingV2ListenerCreateParams;
type Live = NonNullable<DescribeListenersOutput["Listeners"]>[number];

async function createListener(
  params: Params,
  context: ResourceOperationContext | undefined,
): Promise<string> {
  const where =
    params.Port === undefined
      ? "a listener"
      : `a listener on port ${params.Port}`;
  const taken = `Refusing to take over an existing ${NAME} with the same LoadBalancerArn and Port. The load balancer already has ${where}. An interrupted deploy can have made it. If it is yours and carries no traffic, delete it and deploy again.`;
  if (await portIsTaken(params, context)) throw new Error(taken);
  let output;
  try {
    output = await elasticLoadBalancingV2Client().createListener({
      LoadBalancerArn: params.LoadBalancerArn,
      Protocol: params.Protocol,
      Port: params.Port,
      SslPolicy: params.SslPolicy,
      Certificates: params.Certificates,
      DefaultActions: actionsToSend(
        params.DefaultActions,
        params.OidcClientSecret,
      ),
      AlpnPolicy: params.AlpnPolicy,
      MutualAuthentication: params.MutualAuthentication,
      Tags: tagList(params.Tags, "Key", "Value"),
    });
  } catch (error) {
    if (matchError(error)?.kind === "already exists") {
      throw new Error(taken, { cause: error });
    }
    throw createError(error, context);
  }
  return onlyArn(
    "listener",
    output.Listeners?.map((listener) => listener.ListenerArn),
  );
}

/** Without a port, any listener is a conflict. A gateway can have only one. */
async function portIsTaken(
  { LoadBalancerArn, Port }: Params,
  context: ResourceOperationContext | undefined,
): Promise<boolean> {
  try {
    const listener = await findEntry(
      async (Marker) => {
        const page = await elasticLoadBalancingV2Client().describeListeners({
          LoadBalancerArn,
          Marker,
        });
        const entries =
          Port === undefined ? page.Listeners?.slice(0, 1) : page.Listeners;
        return { entries, next: page.NextMarker };
      },
      (entry) => [Port === undefined ? undefined : entry.Port],
      [Port],
    );
    return listener !== undefined;
  } catch (error) {
    throw createError(error, context);
  }
}

async function describe(key: ElasticLoadBalancingV2ListenerKey): Promise<Live> {
  const live = await readOrMissing(NAME, () =>
    findEntry(
      async (Marker) => {
        const page = await elasticLoadBalancingV2Client().describeListeners({
          ListenerArns: [key.ListenerArn],
          Marker,
        });
        return { entries: page.Listeners, next: page.NextMarker };
      },
      (entry) => [entry.ListenerArn],
      [key.ListenerArn],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

const liveAttributes = (key: ElasticLoadBalancingV2ListenerKey) =>
  readAttributes(NAME, () =>
    elasticLoadBalancingV2Client().describeListenerAttributes(key),
  );

/** Returns the config's value if the live one only adds AWS's defaults to it. */
function observedMutualAuthentication(
  live: Live["MutualAuthentication"],
  config: Params["MutualAuthentication"],
): Params["MutualAuthentication"] {
  if (!live && !config) return undefined;
  const { TrustStoreAssociationStatus: _status, ...settings } = live ?? {};
  const filled = (value: object) => ({
    Mode: "off",
    IgnoreClientCertificateExpiry: false,
    AdvertiseTrustStoreCaNames: "off",
    ...compact(value),
  });
  return config && sameValue(filled(settings), filled(config))
    ? config
    : settings;
}
