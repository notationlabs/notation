import type { ListDeploymentsOutput } from "@notation/blueprints-cloudflare/workers";
import { workers } from "src/api/workers";
import type { WorkerScriptSchema } from "./worker-script";

export type Deployment = ListDeploymentsOutput["result"]["deployments"][number];

/**
 * How long `getWorker` may return a Worker's old settings after an update.
 * Blueprint `cloudflare/workers/worker` 1.11.0 assumes this for the settings.
 * Its tests saw old reads after a rename and a delete.
 */
export const WORKER_READ_LAG_SECONDS = 4;

export async function latestDeployment({
  AccountId,
  ScriptName,
}: WorkerScriptSchema["Key"]): Promise<Deployment | undefined> {
  const { result } = await workers.listDeployments({
    account_id: AccountId,
    script_name: ScriptName,
  });
  return result.deployments[0];
}

export function versionForUpdate(
  params: WorkerScriptSchema["Key"],
  deployment: Deployment | undefined,
): string | undefined {
  if (!deployment) return undefined;

  const serving = deployment.versions.filter(
    (version) => version.percentage > 0,
  );

  if (serving.length === 1 && serving[0].percentage === 100) {
    return serving[0].version_id;
  }

  if (serving.length < 2) {
    throw new Error(`Incomplete traffic allocation for ${params.ScriptName}`);
  }

  const split = serving
    .map((version) => `${version.percentage}% on version ${version.version_id}`)
    .join(", ");
  throw new Error(
    `The Worker ${params.ScriptName} is in a gradual rollout: ${split}. A deploy would end the rollout. Finish or cancel it in Cloudflare, then deploy again.`,
  );
}
