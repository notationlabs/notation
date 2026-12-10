import { randomUUID } from "node:crypto";
import { NodeDurableRuntime, createNotationRouter } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { keepDeploymentHold } from "@notation/reconciler/durable";
import { StaticSite } from "./static-site";

const runtime = new NodeDurableRuntime({
  deployment: { app: "static-sites", stage: "dev" },
  databasePath: "sites.db",
});

const resources = [
  new StaticSite("documentation", {
    config: {
      siteDirectory: "sites/docs",
      html: "<h1>Documentation</h1>\n",
    },
  }),
  new StaticSite("status", {
    config: {
      siteDirectory: "sites/status",
      html: "<h1>All systems operational</h1>\n",
    },
  }),
];

// The resume handle for this run: rerunning with the same ID replays
// checkpointed work instead of repeating it.
const executionId = randomUUID();
console.log(`Execution ID ${executionId}`);

// Renews this execution's hold on the deployment while it runs.
const lease = keepDeploymentHold({
  storeClient: runtime.storeClient,
  deploymentId: runtime.deploymentId,
  executionId,
});

const router = createNotationRouter({
  resources,
  state: runtime.state,
  lease,
  registry: createResourceRegistry([StaticSite]),
});

try {
  await runtime.run(router, {
    workflowId: "deploy",
    executionId,
  });
} finally {
  await lease.stop();
  runtime.close();
}
