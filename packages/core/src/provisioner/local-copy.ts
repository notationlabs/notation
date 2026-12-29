import type { StateBackend } from "@notation/state";

/**
 * Stops a command whose shared store has no records of the deployment while
 * the database of this machine has some. A deploy would create every resource
 * again, and a destroy would leave them all behind. If both have records, one
 * of them is out of date, so a warning is enough.
 *
 * The Blood CLI has the same check in blood/packages/cli/local_copy.blood.
 */
export async function checkLocalCopy(
  deploymentId: string,
  shared: Pick<StateBackend, "values">,
  local: Pick<StateBackend, "values"> & { databasePath: string },
): Promise<void> {
  const count = (await local.values()).length;
  if (count === 0) return;
  const { databasePath } = local;
  const resources = count === 1 ? "1 resource" : `${count} resources`;
  if ((await shared.values()).length > 0) {
    console.warn(
      `Warning: ${deploymentId} has records in the shared store, and ${resources} in the local database ${databasePath}. This command uses only the shared store.`,
    );
    return;
  }
  const [, stage] = deploymentId.split(":");
  throw new Error(
    `The shared store has no records of ${deploymentId}, but the local database ${databasePath} has ${resources}. A deploy to the shared store would create them again, and a destroy would leave them behind.
Notation can't move records to a shared store yet. You can do one of these:
- To keep the resources, remove the shared store from the config of the app and go on with the local database.
- To start again in the shared store, remove it from the config, run notation destroy --stage ${stage} (add --live with the Blood CLI), add it again and deploy. This deletes the resources and their data.
- Only move the database file aside if none of its stages still manage live resources.`,
  );
}
