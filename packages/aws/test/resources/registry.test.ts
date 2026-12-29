import { expect, it } from "vitest";
import { isAwsType } from "@notation/reconciler";
import { isResourceClass } from "@notation/resource";
import * as aws from "src/resources";

it("checks the AWS target of each resource exported by this provider", () => {
  const classes = Object.values(aws)
    .flatMap((namespace) => Object.values(namespace))
    .filter(isResourceClass);
  expect(classes.length).toBeGreaterThan(0);
  for (const Resource of classes) {
    expect(Resource.provider).toBe("@notation/aws/resources");
    expect(isAwsType(Resource.type), Resource.type).toBe(true);
  }
});
