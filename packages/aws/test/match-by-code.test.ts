import { matchError } from "@notation/blueprints-core";
import { DAX, AwsError } from "@notation/blueprints-aws-dax";
import { expect, it } from "vitest";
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
