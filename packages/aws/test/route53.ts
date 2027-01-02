import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { amazonRoute53Client } from "src/resources/route53/client";

/** The JSON of a traffic policy that always answers with one address. */
export const trafficPolicyDocument = (address: string) =>
  JSON.stringify({
    AWSPolicyFormatVersion: "2015-10-01",
    RecordType: "A",
    StartEndpoint: "server",
    Endpoints: { server: { Type: "value", Value: address } },
  });

/**
 * A traffic policy with its first version, which Notation has no resource for.
 * AWS charges only for an instance of a policy, which no test creates.
 */
export const TrafficPolicy = resource<{
  Key: { Id: string };
  CreateParams: { Name: string };
  UpdateParams: {};
  ReadResult: {};
}>({
  type: "aws/route53/TestTrafficPolicy",
  provider: "@notation/aws/resources/route53",
  deletes: false,
})
  .defineSchema({
    Id: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ Name }) => {
      const { TrafficPolicy } = await amazonRoute53Client()
        .createTrafficPolicy({
          Name,
          Document: trafficPolicyDocument("192.0.2.1"),
        })
        .catch((error) => {
          throw mapToStandardCreateError(error);
        });
      if (!TrafficPolicy.Id) throw new ResourceCreationUnknownError(Name);
      return { Id: TrafficPolicy.Id };
    },
    // `getTrafficPolicy` also returns a policy that is deleted.
    read: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      const { TrafficPolicies } = await route53
        .listTrafficPolicyVersions({ Id })
        .catch((error) => {
          throw mapToStandardError(error);
        });
      if (TrafficPolicies.length === 0) {
        throw new ResourceNotFoundError("The traffic policy was not found");
      }
      return { Id };
    },
    delete: async ({ Id }) => {
      const route53 = amazonRoute53Client();
      try {
        await route53.deleteTrafficPolicy({ Id, Version: 1 });
      } catch (error) {
        const known = matchError(error, route53.deleteTrafficPolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });
