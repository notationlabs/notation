import { expect, it } from "vitest";
import { isResourceClass } from "@notation/resource";
import * as aws from "src/resources";

it("gives each included class the provider that deploy loads it from", () => {
  const classes = Object.values(aws)
    .flatMap((namespace) => Object.values(namespace))
    .filter(isResourceClass);
  expect(classes.length).toBeGreaterThan(0);
  for (const Resource of classes) {
    // Deploy also checks the account and the region of a class by its provider.
    expect(Resource.provider, Resource.type).toBe("@notation/aws/resources");
  }
});
