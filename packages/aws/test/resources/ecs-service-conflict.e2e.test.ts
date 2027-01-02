import { it } from "vitest";
import { ECSService } from "src/resources/ecs";
import { describeE2e, runPrefix } from "../e2e";
import { expectConflict } from "./conflict";
import { example, writeOnly } from "./ecs-service.example";

const refusal = /Creation of service was not idempotent/;

describeE2e("ECSService with a name that is taken in the cluster", () => {
  it("refuses a service with other settings", async () => {
    const prefix = `${runPrefix}-other`;
    await expectConflict({
      prefix,
      refusal,
      writeOnly,
      first: () => new ECSService("first", example(prefix)),
      second: (params) =>
        new ECSService("second", {
          config: {
            ...(params as ReturnType<typeof example>["config"]),
            Tags: { Name: "other" },
          },
        }),
    });
  });

  it("refuses a service with the same settings", async () => {
    const prefix = `${runPrefix}-same`;
    await expectConflict({
      prefix,
      refusal,
      writeOnly,
      first: () => new ECSService("first", example(prefix)),
      second: (params) =>
        new ECSService("second", {
          config: params as ReturnType<typeof example>["config"],
        }),
    });
  });
});
