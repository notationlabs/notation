/**
 * What `notation deploy` prints when deploy can't make a replace that it
 * decided after it applied the resource. The messages are those that the
 * reconciler's tests assert for the watcher `w` in
 * `credentials/credential-rotation.test.ts`: after the rotation for another
 * resource's change, the deploy fails with one error, and after the
 * rotation for w's own change, it fails with w and the resources that wait
 * for it.
 */
import {
  ResourcesFailedError,
  setConfigFile,
  type Deployment,
} from "@notation/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { deployApp } = vi.hoisted(() => ({ deployApp: vi.fn() }));

vi.mock("@notation/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@notation/core")>()),
  deployApp,
  reviewApp: async () => ({
    createdAt: "",
    nodes: [],
    approval: { code: "", digest: "" },
  }),
  prepareApp: async (deployment: Deployment) => ({
    deployment,
    command: "deploy",
    resources: [],
    accounts: [],
  }),
}));
vi.mock("../src/compile", () => ({ compile: vi.fn(async () => undefined) }));

const { deploy } = await import("../src/deploy");
const { runWithErrorHandling } = await import("../src/run-with-error-handling");

const deployment: Deployment = {
  app: "orders-app",
  stage: "prod",
  entryPoint: "/app/infra/app.ts",
  files: {},
};
const reconcilerFrame =
  "    at assertNoBlockingDependents (file:///app/node_modules/@notation/reconciler/dist/durable/reconcile.js:1:1)";

const afterOther =
  "Cannot replace w in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied w, when deploy rotated a credential for the change to secret:b, and binding blocks its delete, as w is replaced by deleting it first. Deploy can delete those records first only before it applies w. The next deploy decides the replace before it applies w, so it deletes binding first. Deploy again now. Stop if that deploy fails with an error that names w's own change: deploying again won't help then, and that error says what to change. Until a deploy succeeds, w and the resources that this failure leaves as they are keep their credential values, which can include a value that a rotation in this deploy revoked.";
const afterOwn =
  "Cannot replace w in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied w, when deploy rotated a credential for w's own change, and binding blocks its delete, as w is replaced by deleting it first. Deploy can delete those records first only before it applies w. Each deploy that changes w rotates that credential again, which can change the revision of secret:a again, so deploying again will likely fail in the same way. Change the code so that w takes the revision of secret:a in a param that an update can change, or no longer uses the revision of secret:a. If the provider stops changing the revision of secret:a when it updates the resource, the next deploy can replace w, but if it fails with this cause again, it will keep failing until the code changes. Until a deploy succeeds, w and the resources that this failure leaves as they are keep their credential values, which can include a value that a rotation in this deploy revoked.";

async function deployFailing(error: unknown) {
  deployApp.mockRejectedValueOnce(error);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const exitCode = await runWithErrorHandling(
    () => deploy(deployment, { logger }),
    { logger, command: "deploy" },
  );
  return { exitCode, printed: logger.error.mock.calls };
}

describe("notation deploy after a late replace that it can't make", () => {
  beforeEach(() => setConfigFile("/app/notation.config.ts"));
  afterEach(() => setConfigFile(undefined));

  it("prints the whole advice to deploy again, without the reconciler's frames, when the rotation was for another resource", async () => {
    const error = new Error(afterOther);
    error.stack = `Error: ${afterOther}\n${reconcilerFrame}`;

    const { exitCode, printed } = await deployFailing(error);

    expect(exitCode).toBe(1);
    expect(printed).toEqual([[`✗ Error: ${afterOther}`]]);
  });

  it("prints the advice to change the code under w, and lists what waits for w, when the rotation was for w's own change", async () => {
    const error = new ResourcesFailedError({
      workflow: "deploy",
      failed: [
        {
          resourceId: "w",
          name: "Error",
          message: afterOwn,
          stack: `Error: ${afterOwn}\n${reconcilerFrame}`,
        },
      ],
      blocked: [
        { resourceId: "binding", after: ["w"] },
        { resourceId: "secret:b", after: ["w"] },
      ],
      blockedReason: "a resource that they need failed or was left as it is",
    });

    const { exitCode, printed } = await deployFailing(error);

    expect(exitCode).toBe(1);
    expect(printed).toEqual([
      [
        [
          "\nnotation deploy stopped because these resources failed:",
          `  w: ${afterOwn}`,
          "These resources were left as they are, because a resource that they need failed or was left as it is:",
          "  binding (after w)",
          "  secret:b (after w)",
        ].join("\n"),
      ],
    ]);
  });
});
