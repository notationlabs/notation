import type { CredentialRef } from "@notation/resource";
import { fs } from "@notation/std/stateless";
import { WorkerScript, WorkerSubdomain } from "./workers";

export function stateCoordinator(
  id: string,
  options: {
    name: string;
    owner: string;
    bundle: string;
    token: CredentialRef<string>;
  },
) {
  const code = new fs.File(`${id}:code`, {
    config: { filePath: options.bundle },
  });
  const script = new WorkerScript(id, {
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
