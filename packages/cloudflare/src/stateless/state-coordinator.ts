import type { CredentialRef } from "@notation/resource";
import { fs } from "@notation/std/stateless";
import { WorkerScript, WorkerSubdomain } from "./workers";

type CoordinatorOptions = {
  name: string;
  owner: string;
  bundle: string;
  token: CredentialRef<string>;
};

export function stateCoordinator(id: string, options: CoordinatorOptions) {
  return declareStateCoordinator(id, options, WorkerScript);
}

export function declareStateCoordinator(
  id: string,
  options: CoordinatorOptions,
  Script: typeof WorkerScript,
) {
  const code = new fs.File(`${id}:code`, {
    config: { filePath: options.bundle },
  });
  const script = new Script(id, {
    name: options.name,
    owner: options.owner,
    dependencies: { code },
    config: {
      CompatibilityDate: "2026-10-12",
      CompatibilityFlags: ["nodejs_compat"],
      Secrets: { STATE_TOKEN: options.token },
      DurableObjectNamespaces: [{ id: "state", className: "State" }],
      Bindings: [
        {
          type: "durable_object_namespace",
          name: "STATE_DO",
          class_name: "State",
        },
        { type: "version_metadata", name: "VERSION" },
      ],
    },
  });
  return new WorkerSubdomain(`${id}:route`, {
    config: { PreviewsEnabled: false },
    dependencies: { script },
  });
}
