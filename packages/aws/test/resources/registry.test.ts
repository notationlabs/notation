import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isAwsType } from "@notation/reconciler";
import { isResourceClass } from "@notation/resource";
import * as aws from "src/resources";

const shared: {
  records: Record<string, { type: string }>;
  groups: { builtins: string[] };
} = JSON.parse(
  readFileSync(
    new URL("../../../../blood/packages/cli/aws-target.json", import.meta.url),
    "utf8",
  ),
);

it("checks the AWS target of each resource exported by this provider", () => {
  const classes = Object.values(aws)
    .flatMap((namespace) => Object.values(namespace))
    .filter(isResourceClass);
  expect(classes.length).toBeGreaterThan(0);
  const covered = shared.groups.builtins.map((id) => shared.records[id]!.type);
  for (const Resource of classes) {
    expect(Resource.provider).toBe("@notation/aws/resources");
    expect(isAwsType(Resource.type), Resource.type).toBe(true);
    expect(covered, "shared target cases").toContain(Resource.type);
  }
});
