import { bundle } from "@notation/build/resources";
import { WorkerScript } from "src/resources/workers/worker-script";

const entry = "virtual:worker";

// Email Routing is off in the test zone, so no rule receives mail.
export const example = (prefix: string) => {
  const code = bundle({
    id: prefix,
    platform: "workerd",
    entry,
    modules: {
      [entry]: `export default { email: (message) => message.setReject("Closed") };`,
    },
  });
  const mailbox = new WorkerScript("mailbox", {
    dependencies: { code },
    config: { CompatibilityDate: "2026-10-12" },
  });
  const to = (name: string) => [
    {
      type: "literal" as const,
      field: "to" as const,
      value: `${name}@${process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME}`,
    },
  ];
  const config = {
    ZoneId: process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!,
    RuleName: prefix,
    // Cloudflare stores the address in lowercase.
    Matchers: to(`${prefix}-Shop`),
    Actions: [{ type: "drop" as const }],
  };
  const changed = {
    ...config,
    RuleName: `${prefix}-changed`,
    Matchers: to(`${prefix}-Support`),
    Actions: [
      { type: "worker" as const, value: [mailbox.outputRef("ScriptName")] },
    ],
    Enabled: false,
    Priority: 5,
  };
  return {
    dependencies: { mailbox },
    config,
    changed,
    drift: {
      ...changed,
      RuleName: `${prefix}-drifted`,
      Actions: config.Actions,
    },
  };
};
