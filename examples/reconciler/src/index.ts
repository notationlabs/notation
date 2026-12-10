import { randomUUID } from "node:crypto";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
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

// Each run is a new execution. A run after a crash reads state and skips
// the resources that are already deployed.
const executionId = randomUUID();
console.log(`Execution ID ${executionId}`);

// `runHoldingDeployment` keeps this execution's hold on the deployment while
// it runs.
try {
  await runHoldingDeployment({
    runtime,
    resources,
    registry: createResourceRegistry([StaticSite]),
    workflowId: "deploy",
    executionId,
  });
} finally {
  runtime.close();
}
