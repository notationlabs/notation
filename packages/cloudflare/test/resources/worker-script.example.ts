import { bundle } from "@notation/build/resources";

const entry = "virtual:worker";

/** Leaves out ScriptName, which deploy generates from the prefix. */
export const example = (prefix: string) => {
  const code = bundle({
    id: prefix,
    platform: "workerd",
    entry,
    modules: {
      [entry]: `export default { fetch: () => new Response("ok") };`,
    },
  });
  const config = {
    CompatibilityDate: "2026-10-12",
    Bindings: [{ type: "plain_text" as const, name: "STAGE", text: "created" }],
    Observability: { enabled: true as const, head_sampling_rate: 0.5 },
  };
  const changed = {
    ...config,
    CompatibilityFlags: ["nodejs_compat"],
    Bindings: [{ type: "plain_text" as const, name: "STAGE", text: "changed" }],
    Observability: { enabled: true as const, head_sampling_rate: 0.1 },
  };
  return {
    dependencies: { code },
    config,
    changed,
    // Differs from `config` too. Deploy takes the previous value for a stale
    // read for a few seconds after an update.
    drift: { ...changed, Observability: { enabled: false as const } },
    // Deploy doesn't read the bindings.
    writeOnly: ["Bindings" as const],
  };
};
