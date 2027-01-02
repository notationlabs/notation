import { matchError } from "@notation/blueprints-core";
import { DAX, AwsError } from "@notation/blueprints-aws-dax";
import { expect, it } from "vitest";
import { mapToStandardError } from "src/resources/utils/errors";
import { matchByCode } from "src/resources/utils/match-by-code";

const kindOf = (call: string, code: string, status: number) => {
  const details = { service: "dax", call, code, status, message: "" };
  const error = new AwsError(details);
  matchByCode("dax", error);
  return matchError(error, new DAX().describeClusters)?.kind;
};

it("recognises an error whose status differs from the blueprint", () => {
  // The blueprint has the status 404 from AWS's documentation.
  expect(kindOf("DescribeClusters", "ClusterNotFoundFault", 400)).toBe(
    "not found",
  );
});

it("recognises an error whose code has another ending than in the blueprint", () => {
  const error = new AwsError({
    service: "redshift",
    call: "DescribeClusters",
    // The blueprint has `ClusterNotFound`.
    code: "ClusterNotFoundFault",
    status: 404,
    message: "Cluster test not found.",
  });
  matchByCode("redshift", error);
  expect(error.matched).toMatchObject({ kind: "not found" });
});

// The blueprints of these services don't list the code for the call.
it.each([
  ["route53", "ListTrafficPolicyVersions", "Throttling", 400],
  ["route53", "ListCidrCollections", "Throttling", 400],
  ["ecr", "DescribeRepositories", "ThrottlingException", 400],
  ["s3", "GetBucketLogging", "SlowDown", 503],
])("tries %s %s again after %s", (service, call, code, status) => {
  const message = "Rate exceeded";
  const error = new AwsError({ service, call, code, status, message });
  expect(mapToStandardError(error)).toBe(error);
  matchByCode(service, error);
  expect(mapToStandardError(error)).toMatchObject({ throttled: true });
});

it("leaves other errors unknown", () => {
  // The blueprint doesn't list this code for the call.
  expect(kindOf("DescribeClusters", "SubnetGroupNotFoundFault", 400)).toBe(
    undefined,
  );
  expect(kindOf("DescribeClusters", "ClusterNotFoundFault", 503)).toBe(
    undefined,
  );
  const error = new Error("offline");
  matchByCode("dax", error);
  expect(error).not.toHaveProperty("matched");
});

it("leaves an error unknown if the blueprint also compares its message", () => {
  const error = new AwsError({
    service: "cloudfront",
    call: "DescribeFunction",
    code: "NoSuchFunctionExists",
    status: 400,
    message: "Another problem",
  });
  matchByCode("cloudfront", error);
  expect(error.matched).toBeUndefined();
});

it("recognises a missing resource by the message that AWS gives for it", () => {
  const kind = (message: string) => {
    const error = new AwsError({
      service: "transcribe",
      call: "GetVocabulary",
      code: "BadRequestException",
      status: 400,
      message,
    });
    matchByCode("transcribe", error);
    return (error.matched as { kind?: string } | undefined)?.kind;
  };
  expect(kind("The requested vocabulary couldn't be found. Check")).toBe(
    "not found",
  );
  expect(kind("The name is too long")).not.toBe("not found");
});

// These are the messages that AWS gave, with other names.
it.each([
  [
    "athena",
    "GetNamedQuery",
    "InvalidRequestException",
    "NamedQuery: 01 does not exist",
  ],
  [
    "auto-scaling",
    "DescribePolicies",
    "ValidationError",
    "Group shop not found",
  ],
  [
    "auto-scaling",
    "DescribeScheduledActions",
    "ValidationError",
    "Group shop not found",
  ],
  [
    "batch",
    "DescribeConsumableResource",
    "ClientException",
    "arn:aws:batch:eu-west-2:123456789012:consumable-resource/shop does not exist",
  ],
  [
    "ec2",
    "DescribeIpams",
    "InvalidIpamId.NotFound",
    "The IPAM (ipam-01) does not exist.",
  ],
  [
    "ec2",
    "DescribeIpamPools",
    "InvalidIpamPoolId.NotFound",
    "The IPAM pool (ipam-pool-01) does not exist.",
  ],
  [
    "ec2",
    "DescribeVpcEndpointConnectionNotifications",
    "InvalidConnectionNotification",
    "Connection notification vpce-nfn-01 not found",
  ],
  [
    "sagemaker",
    "DescribeProcessingJob",
    "ValidationException",
    "Could not find requested job with name: shop",
  ],
  [
    "transcribe",
    "GetCallAnalyticsCategory",
    "BadRequestException",
    "The category that you’ve specified couldn’t be found.",
  ],
])("recognises a missing resource of %s %s", (service, call, code, message) => {
  const details = { service, call, code, status: 400, message };
  const error = new AwsError(details);
  matchByCode(service, error);
  expect(error.matched).toMatchObject({ kind: "not found" });
  const other = new AwsError({ ...details, message: "Another problem" });
  matchByCode(service, other);
  expect((other.matched as any)?.kind).not.toBe("not found");
});
