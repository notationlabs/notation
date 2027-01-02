// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { change, remove } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { elasticLoadBalancingClient } from "./client";
import { ElasticLoadBalancingLoadBalancer } from "./elastic-load-balancing-load-balancer";
import { ElasticLoadBalancingPolicy } from "./elastic-load-balancing-policy";
import {
  describeLoadBalancer,
  describeParent,
  type LiveLoadBalancer,
} from "./shared";

const NAME = "ElasticLoadBalancingBackendServerPolicies";

export type ElasticLoadBalancingBackendServerPoliciesKey = {
  LoadBalancerName: string;
  InstancePort: number;
};

export type ElasticLoadBalancingBackendServerPoliciesUpdateParams = {
  PolicyNames: string[];
};

export type ElasticLoadBalancingBackendServerPoliciesSchema = {
  Key: ElasticLoadBalancingBackendServerPoliciesKey;
  CreateParams: ElasticLoadBalancingBackendServerPoliciesKey &
    ElasticLoadBalancingBackendServerPoliciesUpdateParams;
  UpdateParams: ElasticLoadBalancingBackendServerPoliciesUpdateParams;
  ReadResult: {};
};

const elasticLoadBalancingBackendServerPolicies =
  resource<ElasticLoadBalancingBackendServerPoliciesSchema>({
    type: "aws/elastic-load-balancing/ElasticLoadBalancingBackendServerPolicies",
    provider: "@notation/aws/resources/elastic-load-balancing",
    deletes: "checks of server certificates, or Proxy Protocol, on the port",
    untested: true,
    requireCreateResult: true,
    readLagsCreate: true,
    blocksDeleteOf: [
      ElasticLoadBalancingLoadBalancer.type,
      ElasticLoadBalancingPolicy.type,
    ],
  });

const policiesOf = (live: LiveLoadBalancer, port: number): string[] =>
  live.BackendServerDescriptions?.find(
    ({ InstancePort }) => InstancePort === port,
  )?.PolicyNames ?? [];

/**
 * Untested. Replacement is disabled. The policies that are enabled on a port of
 * the servers of a Classic Load Balancer. Deploy refuses a port that already
 * has policies. If someone else enables policies between the read and the
 * create, deploy overwrites them.
 *
 * Follows the blueprint `aws/elastic-load-balancing/backend-server-policies` at version 1.0.0.
 */
export const ElasticLoadBalancingBackendServerPolicies =
  elasticLoadBalancingBackendServerPolicies
    .defineSchema({
      /** The name of the load balancer. */
      LoadBalancerName: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      /** The port of the servers, which a listener sends its traffic to. */
      InstancePort: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        secondaryKey: true,
        value: v.pipe(
          v.number(),
          v.integer(),
          v.minValue(1),
          v.maxValue(65535),
        ),
      },
      /** All policies of the port. An update disables every other one. */
      PolicyNames: {
        propertyType: "param",
        presence: "required",
        value: v.pipe(
          v.array(v.string()),
          v.minLength(1, "Expected at least one policy"),
        ),
      },
    } as const)
    .defineOperations({
      create: async ({ LoadBalancerName, InstancePort, PolicyNames }) => {
        const live = await describeParent(LoadBalancerName);
        const existing = policiesOf(live, InstancePort);
        if (existing.length > 0) {
          throw new Error(
            `The port ${InstancePort} of the servers of ${LoadBalancerName} already has the policies ${existing.join(", ")}, and Notation can't confirm that this deployment enabled them. An interrupted deploy can have done it. If nothing else manages them, disable them and deploy again.`,
          );
        }
        try {
          await elasticLoadBalancingClient().setLoadBalancerPoliciesForBackendServer(
            { LoadBalancerName, InstancePort, PolicyNames },
          );
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      },

      read: async (key, _context, params) => {
        const live = await describeLoadBalancer(NAME, key.LoadBalancerName);
        const PolicyNames = policiesOf(live, key.InstancePort);
        if (PolicyNames.length === 0) {
          throw new ResourceNotFoundError(`${NAME} was not found`);
        }
        return inConfigOrder({ ...key, PolicyNames }, params, ["PolicyNames"]);
      },

      update: async (key, _patch, { PolicyNames }) => {
        await change(() =>
          elasticLoadBalancingClient().setLoadBalancerPoliciesForBackendServer({
            LoadBalancerName: key.LoadBalancerName,
            InstancePort: key.InstancePort,
            PolicyNames,
          }),
        );
      },

      delete: ({ LoadBalancerName, InstancePort }) =>
        remove(() =>
          elasticLoadBalancingClient().setLoadBalancerPoliciesForBackendServer({
            LoadBalancerName,
            InstancePort,
            PolicyNames: [],
          }),
        ),

      rejectChange: (_previous, _desired, { replace }) =>
        replace
          ? `Replacing this ${NAME} would disable the policies of a port that can have traffic. Declare the other port with another ID, deploy, then remove this one.`
          : undefined,
    });

export type ElasticLoadBalancingBackendServerPoliciesInstance = InstanceType<
  typeof ElasticLoadBalancingBackendServerPolicies
>;
