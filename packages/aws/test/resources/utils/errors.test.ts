import { describe, expect, it } from "vitest";
import {
  AwsError,
  AwsNetworkError,
} from "@notation/blueprints-aws-cloudwatch-logs";
import { awsCallMayHaveTakenEffect } from "src/resources/utils/errors";

describe("awsCallMayHaveTakenEffect", () => {
  it.each([
    ["a server error", { $metadata: { httpStatusCode: 503 } }, true],
    [
      "a timeout",
      Object.assign(new Error("t"), { name: "TimeoutError" }),
      true,
    ],
    [
      "a reset connection",
      Object.assign(new Error("r"), { code: "ECONNRESET" }),
      true,
    ],
    ["a client error", { $metadata: { httpStatusCode: 400 } }, false],
    [
      "a Blueprints client's error for a server error",
      new AwsError({ service: "s", call: "C", message: "m", status: 500 }),
      true,
    ],
    [
      "a Blueprints client's error for a client error",
      new AwsError({ service: "s", call: "C", message: "m", status: 400 }),
      false,
    ],
    [
      "a Blueprints client's error for a call that AWS didn't answer",
      new AwsNetworkError({ service: "s", call: "C", message: "m" }),
      true,
    ],
    ["an error from Notation code", new Error("hash mismatch"), false],
    ["a value that is not an object", "boom", false],
  ])("classifies %s", (_name, error, expected) => {
    expect(awsCallMayHaveTakenEffect(error)).toBe(expected);
  });
});
