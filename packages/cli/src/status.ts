import {
  NodeDurableRuntime,
  resolveDeploymentId,
  type DeploymentIdentity,
  type NotationConfig,
} from "@notation/core";
import { CliError, withoutChanges } from "./cli-error";
import { defaultLogger, type Logger } from "./logger";
import { createJsonOutput, type OutputMode } from "./output";
import { indent } from "./render/row";
import { urlLines } from "./render/run-view";
import { styler, type Style } from "./style";

type SavedResource = Awaited<
  ReturnType<NodeDurableRuntime["state"]["values"]>
>[number];

/**
 * Lists what is deployed, from the saved state. It doesn't compile the app
 * or call a provider.
 */
export async function status(
  deployment: DeploymentIdentity & { state: NotationConfig["state"] },
  opts: { output?: OutputMode; logger?: Logger } = {},
): Promise<void> {
  if (deployment.state === false) {
    throw new CliError("Status is unavailable with state: false");
  }
  const logger = opts.logger ?? defaultLogger;
  const id = resolveDeploymentId(deployment);
  const resources = await withoutChanges(() => savedResources(deployment));

  if (opts.output && opts.output !== "text") {
    const { print, restore } = createJsonOutput(opts.output);
    for (const resource of resources) {
      print({
        event: "status.resource",
        id: resource.id,
        type: resource.type,
        ...(resource.group ? { group: resource.group } : {}),
        status: unfinished(resource) ? "unfinished" : "deployed",
        lastOperation: resource.lastOperation,
        lastOperationAt: resource.lastOperationAt,
        ...(resource.urls?.length ? { urls: resource.urls } : {}),
        dependsOn: resource.dependsOn ?? [],
      });
    }
    print({
      event: "status.finished",
      status: "ok",
      deploymentId: id,
      resources: resources.length,
    });
    restore();
    return;
  }
  for (const line of statusLines(styler(), id, resources)) logger.info(line);
}

async function savedResources(
  deployment: DeploymentIdentity & { state: NotationConfig["state"] },
): Promise<SavedResource[]> {
  const runtime = await NodeDurableRuntime.open({ deployment });
  try {
    return await runtime.state.values();
  } finally {
    runtime.close();
  }
}

export function statusLines(
  style: Style,
  deploymentId: string,
  resources: SavedResource[],
): string[] {
  const sorted = [...resources].sort((a, b) => a.id.localeCompare(b.id));
  const urls = Object.fromEntries(
    sorted.flatMap(({ id, urls }) => (urls?.length ? [[id, urls]] : [])),
  );
  const count = sorted.length;
  return [
    style("bold", deploymentId),
    "From the saved state",
    "",
    ...sorted.flatMap((resource) => {
      const problem = unfinished(resource);
      const id = style("bold", resource.id);
      return problem
        ? [`${style("yellow", "!")} ${id}`, ...indent([problem])]
        : [`${style("dim", "·")} ${id}`];
    }),
    ...(count > 0 ? [""] : []),
    style(
      "bold",
      count === 0
        ? "Nothing is deployed"
        : `${count} resource${count === 1 ? "" : "s"}`,
    ),
    ...(Object.keys(urls).length > 0 ? ["", ...urlLines(style, urls)] : []),
  ];
}

/** What an earlier deploy left to do, or undefined if it finished. */
function unfinished(resource: SavedResource): string | undefined {
  if (resource.lastOperation === "creating") {
    return "create didn't finish, and the next deploy continues it";
  }
  if (resource.pendingUpdate) {
    return "update didn't finish, and the next deploy continues it";
  }
  if (resource.retired?.length) {
    const copies = resource.retired.length;
    return `${copies} old ${copies === 1 ? "copy" : "copies"} not deleted yet, and the next deploy deletes ${copies === 1 ? "it" : "them"}`;
  }
  return undefined;
}
