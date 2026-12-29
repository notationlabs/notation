import { ResourcesFailedError, setConfigFile } from "@notation/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithErrorHandling } from "../src/run-with-error-handling";

const reconcilerFrame =
  "    at plan (file:///app/node_modules/@notation/reconciler/dist/plan.js:12:1)";
const infraFrame = "    at defineBucket (file:///app/infra.ts:4:3)";

describe("CLI error handling", () => {
  beforeEach(() => setConfigFile("/app/notation.config.ts"));
  afterEach(() => setConfigFile(undefined));

  it("reports credential failures with command-specific guidance", async () => {
    const error = new Error("Could not load credentials");
    error.name = "CredentialsProviderError";
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const exitCode = await runWithErrorHandling(
      async () => {
        throw error;
      },
      { logger, command: "deploy" },
    );

    expect(exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(logger.error).toHaveBeenCalledWith(
      "\nAWS credentials not found.",
      "\n\nEnsure you have a default profile set up in ~/.aws/credentials.",
      "\n\nIf using another profile run AWS_PROFILE=otherProfile notation deploy.\n",
    );
  });

  it("prints the message of any other error and where it came from", async () => {
    const error = new Error("deploy failed");
    error.stack = ["Error: deploy failed", reconcilerFrame, infraFrame].join(
      "\n",
    );
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const exitCode = await runWithErrorHandling(
      async () => {
        throw error;
      },
      { logger, command: "deploy" },
    );

    expect(exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      "✗ Error: deploy failed\n  Source: infra.ts:4:3",
    );
  });

  it("prints one line for an error that an event reported", async () => {
    const error = Object.assign(new Error("The bucket still has objects"), {
      reportedOperation: { operation: "delete", resourceId: "bucket" },
    });
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    const exitCode = await runWithErrorHandling(
      async () => {
        throw error;
      },
      { logger, command: "destroy" },
    );

    expect(exitCode).toBe(1);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      "\nnotation destroy stopped because delete bucket failed.",
    );
  });

  it("adds the message of an error that wraps a reported error", async () => {
    const cause = Object.assign(new Error("Could not read a credential"), {
      reportedOperation: {
        operation: "rotate",
        resourceId: "app",
        credential: "privateKey",
      },
    });
    const error = new Error("Run notation deploy --stage prod", { cause });
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await runWithErrorHandling(
      async () => {
        throw error;
      },
      { logger, command: "deploy" },
    );

    expect(logger.error.mock.calls).toEqual([
      ["\nnotation deploy stopped because rotate privateKey of app failed."],
      ["Run notation deploy --stage prod"],
    ]);
  });

  it("prints any other error unchanged with debug", async () => {
    const error = new Error("deploy failed");
    const stack = ["Error: deploy failed", reconcilerFrame, infraFrame].join(
      "\n",
    );
    error.stack = stack;
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await runWithErrorHandling(
      async () => {
        throw error;
      },
      { logger, command: "deploy", debug: true },
    );

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(error);
    expect(error.stack).toBe(stack);
  });

  it("prints a reported error in full with debug", async () => {
    const error = Object.assign(new Error("The bucket still has objects"), {
      reportedOperation: { operation: "delete", resourceId: "bucket" },
    });
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

    await runWithErrorHandling(
      async () => {
        throw error;
      },
      { logger, command: "destroy", debug: true },
    );

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(error);
  });

  describe("a deploy in which several resources failed", () => {
    const failures = (
      failed: ResourcesFailedError["failed"],
      blocked: ResourcesFailedError["blocked"] = [],
    ) =>
      new ResourcesFailedError({
        workflow: "deploy",
        failed,
        blocked,
        blockedReason: "a resource that they need failed",
      });

    it("names the operation of each reported failure, gives the message of any other, and lists the blocked resources", async () => {
      const error = failures(
        [
          {
            resourceId: "api",
            name: "Error",
            message: "The API was refused",
            reportedOperation: { operation: "create", resourceId: "api" },
          },
          {
            resourceId: "app",
            name: "Error",
            message: "Could not rotate",
            reportedOperation: {
              operation: "rotate",
              resourceId: "app",
              credential: "privateKey",
            },
          },
          {
            resourceId: "table",
            name: "ValueValidationError",
            message: "Invalid params:\nname is required",
          },
        ],
        [{ resourceId: "fn", after: ["api", "table"] }],
      );
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

      const exitCode = await runWithErrorHandling(
        async () => {
          throw error;
        },
        { logger, command: "deploy" },
      );

      expect(exitCode).toBe(1);
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        [
          "\nnotation deploy stopped because these resources failed:",
          "  api: create api failed",
          "  app: rotate privateKey of app failed",
          "  table: Invalid params:",
          "    name is required",
          "These resources were left as they are, because a resource that they need failed:",
          "  fn (after api, table)",
        ].join("\n"),
      );
    });

    it("adds the message of an error that wraps them", async () => {
      const cause = failures([
        { resourceId: "a", name: "Error", message: "a failed" },
        { resourceId: "b", name: "Error", message: "b failed" },
      ]);
      const error = new Error("Run notation deploy --stage prod", { cause });
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

      await runWithErrorHandling(
        async () => {
          throw error;
        },
        { logger, command: "deploy" },
      );

      expect(logger.error.mock.calls).toEqual([
        [
          "\nnotation deploy stopped because these resources failed:\n  a: a failed\n  b: b failed",
        ],
        ["Run notation deploy --stage prod"],
      ]);
    });

    it("prints the project's frames of a failure that no event reported, and its whole stack with debug", async () => {
      const stack = [
        "ValueValidationError: Invalid params:",
        "name is required",
        reconcilerFrame,
        infraFrame,
        "Caused by: Error: too short",
        reconcilerFrame,
      ].join("\n");
      const error = failures([
        {
          resourceId: "table",
          name: "ValueValidationError",
          message: "Invalid params:\nname is required",
          stack,
        },
        {
          resourceId: "api",
          name: "Error",
          message: "The API was refused",
          stack: `Error: The API was refused\n${reconcilerFrame}`,
          reportedOperation: { operation: "create", resourceId: "api" },
        },
      ]);
      const run = async (debug: boolean) => {
        const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        await runWithErrorHandling(
          async () => {
            throw error;
          },
          { logger, command: "deploy", debug },
        );
        return logger.error.mock.calls;
      };

      expect(await run(false)).toEqual([
        [
          [
            "\nnotation deploy stopped because these resources failed:",
            "  table: Invalid params:",
            "    name is required",
            `    ${infraFrame}`,
            "    Caused by: Error: too short",
            "  api: create api failed",
          ].join("\n"),
        ],
      ]);
      expect(await run(true)).toEqual([
        [
          [
            "\nnotation deploy stopped because these resources failed:",
            `  table: ${stack.replaceAll("\n", "\n    ")}`,
            "  api: Error: The API was refused",
            `    ${reconcilerFrame}`,
          ].join("\n"),
        ],
      ]);
    });

    it("adds the guidance for missing AWS credentials", async () => {
      const error = failures([
        {
          resourceId: "a",
          name: "CredentialsProviderError",
          message: "Could not load credentials",
        },
        {
          resourceId: "b",
          name: "CredentialsProviderError",
          message: "Could not load credentials",
        },
      ]);
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

      await runWithErrorHandling(
        async () => {
          throw error;
        },
        { logger, command: "deploy" },
      );

      expect(logger.error).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenLastCalledWith(
        "\nAWS credentials not found.",
        "\n\nEnsure you have a default profile set up in ~/.aws/credentials.",
        "\n\nIf using another profile run AWS_PROFILE=otherProfile notation deploy.\n",
      );
    });
  });
});
