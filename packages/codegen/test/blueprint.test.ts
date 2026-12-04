import { describe, expect, it } from "vitest";
import { valueTypeName } from "../src/blueprint.ts";

describe("valueTypeName", () => {
  it("names the type after the resource and the field's path", () => {
    expect(valueTypeName("Bucket", "location")).toBe("BucketLocation");
    expect(valueTypeName("Bucket", "cors.rules[].allowed.methods")).toBe(
      "BucketCorsRulesAllowedMethods",
    );
  });

  it("doesn't give the resource's name twice to a path whose first word is the name", () => {
    expect(valueTypeName("LogGroup", "logGroupClass")).toBe("LogGroupClass");
  });

  it("gives the resource's name to a path that only starts with its letters, or is its name", () => {
    expect(valueTypeName("Bucket", "bucketing")).toBe("BucketBucketing");
    expect(valueTypeName("Bucket", "bucket")).toBe("BucketBucket");
  });
});
