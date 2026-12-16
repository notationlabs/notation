import { fileURLToPath } from "node:url";
import { stateOrigin, type ManagedStateStore } from "@notation/core/config";
import type { CredentialRef } from "@notation/resource";
import { accountId } from "src/api/client";
import { assertWorkerId } from "src/id";
import { getDeployedVersion } from "src/resources/workers/worker-script";
import {
  readOwnedWorker,
  servingVersion,
  statelessWorkerScript,
} from "src/resources/workers/worker-script.stateless";
import { subdomainOutput } from "src/resources/workers/worker-subdomain";
import { declareStateCoordinator } from "src/stateless/state-coordinator";

const serviceTag = "notation:service:state-store";

export function stateStore({
  name,
  url,
  token,
}: {
  name: string;
  url?: string;
  token?: CredentialRef<string>;
}): ManagedStateStore {
  assertWorkerId("stateStore", name);
  const pinned = url === undefined ? undefined : stateOrigin(url);

  function validateOrigin(origin: string) {
    if (pinned !== undefined && pinned !== origin) {
      throw new Error(`Configured state URL does not match ${origin}`);
    }
    return origin;
  }

  return {
    name,
    url,
    token,
    async check({ app }) {
      const key = { AccountId: accountId(), ScriptName: name };
      const worker = await readOwnedWorker(key, app);

      if (!worker) return undefined;

      const id = await servingVersion(key);
      const enabled = worker.subdomain?.enabled === true;

      if (!id) {
        if (enabled || pinned || !worker.tags?.includes(serviceTag)) {
          throw new Error(`State Worker ${name} has no deployment`);
        }

        return undefined;
      }

      const version = await getDeployedVersion(key, id, {
        since: Date.now(),
        tries: 0,
      });
      const bindings = version.bindings ?? [];
      if (
        version.id !== id ||
        !bindings.some(
          (b) => b.type === "secret_text" && b.name === "STATE_TOKEN",
        ) ||
        !bindings.some(
          (b) =>
            b.type === "durable_object_namespace" &&
            b.name === "STATE_DO" &&
            b.class_name === "State" &&
            !b.script_name &&
            b.namespace_id,
        )
      ) {
        throw new Error(`Invalid state bindings on Worker ${name}`);
      }
      return { url: (await subdomainOutput(key)).Url, enabled };
    },
    provision({ app, token, action }) {
      const Script = statelessWorkerScript({
        action,
        serviceTag,
        async preflight(key) {
          validateOrigin((await subdomainOutput(key)).Url);
        },
      });
      const route = declareStateCoordinator(
        "state",
        {
          name,
          owner: app,
          token,
          bundle: fileURLToPath(new URL("./runtime.mjs", import.meta.url)),
        },
        Script,
      );
      return { url: route.outputRef("Url") };
    },
  };
}
