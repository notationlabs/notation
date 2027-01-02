// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import {
  change,
  orMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { configureNew } from "src/resources/utils/configure-new";
import { optionalPackage } from "src/resources/utils/optional-package";
import { elasticLoadBalancingClient } from "./client";
import { ElasticLoadBalancingLoadBalancer } from "./elastic-load-balancing-load-balancer";
import { ElasticLoadBalancingPolicy } from "./elastic-load-balancing-policy";
import {
  changeCertificate,
  createError,
  describeLoadBalancer,
  describeParent,
  whileNew,
  type LiveLoadBalancer,
} from "./shared";

const values = (
  await optionalPackage(
    "elastic-load-balancing",
    () => import("@notation/blueprints-aws-elastic-load-balancing/listener"),
  )
).values;

const NAME = "ElasticLoadBalancingListener";

export type ElasticLoadBalancingListenerKey = {
  LoadBalancerName: string;
  LoadBalancerPort: number;
};

export type ElasticLoadBalancingListenerUpdateParams = {
  SSLCertificateId?: string;
  /** All policies of the listener. `[]` disables all of them. */
  PolicyNames?: string[];
};

export type ElasticLoadBalancingListenerCreateParams =
  ElasticLoadBalancingListenerKey &
    ElasticLoadBalancingListenerUpdateParams & {
      Protocol: (typeof values)["Protocol"][number];
      InstanceProtocol?: (typeof values)["InstanceProtocol"][number];
      InstancePort: number;
    };

export type ElasticLoadBalancingListenerSchema = {
  Key: ElasticLoadBalancingListenerKey;
  CreateParams: ElasticLoadBalancingListenerCreateParams;
  UpdateParams: ElasticLoadBalancingListenerUpdateParams;
  ReadResult: {};
};

const elasticLoadBalancingListener =
  resource<ElasticLoadBalancingListenerSchema>({
    type: "aws/elastic-load-balancing/ElasticLoadBalancingListener",
    provider: "@notation/aws/resources/elastic-load-balancing",
    deletes: "traffic on the port",
    untested: true,
    requireCreateResult: true,
    readLagsCreate: true,
    blocksDeleteOf: [
      ElasticLoadBalancingLoadBalancer.type,
      ElasticLoadBalancingPolicy.type,
    ],
  });

const port = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(65535));

const KEPT = ["SSLCertificateId", "PolicyNames"] as const;

const keptMessage = (param: (typeof KEPT)[number]) =>
  param === "PolicyNames"
    ? "AWS keeps the policies of the listener when your code leaves out PolicyNames. Set PolicyNames to [] to disable them."
    : "An HTTPS or SSL listener needs its certificate. Set another certificate instead.";

const listenerOn = (live: LiveLoadBalancer, LoadBalancerPort: number) =>
  live.ListenerDescriptions?.find(
    ({ Listener }) => Listener?.LoadBalancerPort === LoadBalancerPort,
  );

/**
 * Untested. Replacement is disabled. A port of a Classic Load Balancer and the
 * server port that it sends traffic to. Deploy refuses a port that already has
 * a listener. If someone else creates one with the same settings between the
 * read and the create, deploy takes it over.
 *
 * Deploy can't see whether the protocols or the server port differ from your
 * code.
 *
 * Follows the blueprint `aws/elastic-load-balancing/listener` at version 1.0.0.
 */
export const ElasticLoadBalancingListener = elasticLoadBalancingListener
  .defineSchema({
    /** The name of the load balancer. */
    LoadBalancerName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    /** The port that clients connect to. */
    LoadBalancerPort: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: port,
    },
    /** The protocol of the clients. */
    Protocol: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.picklist(values.Protocol),
    },
    /** The protocol between the load balancer and the servers. */
    InstanceProtocol: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.picklist(values.InstanceProtocol),
    },
    /** The port of the servers. */
    InstancePort: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: port,
    },
    /** [HTTPS and SSL] The ARN of a certificate in ACM or IAM. */
    SSLCertificateId: {
      propertyType: "param",
      presence: "optional",
      value: v.string(),
    },
    /** All policies of the listener. An update disables every other one. */
    PolicyNames: {
      propertyType: "param",
      presence: "optional",
      value: v.array(v.string()),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { LoadBalancerName, LoadBalancerPort, PolicyNames } = params;
      const client = elasticLoadBalancingClient();
      if (!context?.created) {
        const taken = `The load balancer ${LoadBalancerName} already has a listener on port ${LoadBalancerPort}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and carries no traffic, delete it and deploy again. If the config of the load balancer lists the port, remove it from one of them.`;
        const live = await describeParent(LoadBalancerName);
        if (listenerOn(live, LoadBalancerPort)) throw new Error(taken);
        try {
          await client.createLoadBalancerListeners({
            LoadBalancerName,
            Listeners: [
              {
                Protocol: params.Protocol,
                LoadBalancerPort,
                InstanceProtocol: params.InstanceProtocol,
                InstancePort: params.InstancePort,
                SSLCertificateId: params.SSLCertificateId,
              },
            ],
          });
        } catch (error) {
          throw createError(error, context, taken);
        }
      }
      if (PolicyNames) {
        await configureNew(
          `the listener on port ${LoadBalancerPort}`,
          context,
          { created: true },
          {
            configure: () =>
              whileNew(context, () =>
                client.setLoadBalancerPoliciesOfListener({
                  LoadBalancerName,
                  LoadBalancerPort,
                  PolicyNames,
                }),
              ),
            delete: () =>
              client.deleteLoadBalancerListeners({
                LoadBalancerName,
                LoadBalancerPorts: [LoadBalancerPort],
              }),
          },
        );
      }
    },

    read: async (key, _context, params) => {
      const live = await describeLoadBalancer(NAME, key.LoadBalancerName);
      const found = listenerOn(live, key.LoadBalancerPort);
      if (!found) throw new ResourceNotFoundError(`${NAME} was not found`);
      return inConfigOrder(
        {
          ...key,
          SSLCertificateId: found.Listener.SSLCertificateId,
          PolicyNames: found.PolicyNames ?? [],
        },
        params,
        ["PolicyNames"],
      );
    },

    update: async (key, patch, params, _state, context) => {
      const kept = KEPT.find(
        (name) => name in patch && params[name] === undefined,
      );
      if (kept) throw new Error(keptMessage(kept));
      const client = elasticLoadBalancingClient();
      const { SSLCertificateId, PolicyNames } = params;
      if ("SSLCertificateId" in patch && SSLCertificateId) {
        await changeCertificate(context, () =>
          client.setLoadBalancerListenerSSLCertificate({
            LoadBalancerName: key.LoadBalancerName,
            LoadBalancerPort: key.LoadBalancerPort,
            SSLCertificateId,
          }),
        );
      }
      if ("PolicyNames" in patch && PolicyNames) {
        await change(() =>
          client.setLoadBalancerPoliciesOfListener({
            LoadBalancerName: key.LoadBalancerName,
            LoadBalancerPort: key.LoadBalancerPort,
            PolicyNames,
          }),
        );
      }
    },

    delete: async ({ LoadBalancerName, LoadBalancerPort }) => {
      const live = await orMissing(
        describeLoadBalancer(NAME, LoadBalancerName),
      );
      // AWS doesn't say what it does for a port without a listener.
      if (!live || !listenerOn(live, LoadBalancerPort)) return;
      await remove(() =>
        elasticLoadBalancingClient().deleteLoadBalancerListeners({
          LoadBalancerName,
          LoadBalancerPorts: [LoadBalancerPort],
        }),
      );
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would stop the traffic on port ${previous.LoadBalancerPort}.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const kept = removedParam(previous, desired, KEPT);
      return kept && keptMessage(kept);
    },
  });

export type ElasticLoadBalancingListenerInstance = InstanceType<
  typeof ElasticLoadBalancingListener
>;
