import { randomBytes } from "node:crypto";
import { Tunnel } from "src/resources/tunnels";

const secret = randomBytes(32).toString("base64");

export const example = (prefix: string) => {
  const tunnel = new Tunnel("tunnel", {
    config: { TunnelName: prefix, TunnelSecret: secret },
  });
  const config = {
    Hostname: `${prefix}.internal`,
    TunnelId: tunnel.outputRef("TunnelId"),
  };
  return {
    config: { ...config, Comment: "staging", MatchType: "exact" as const },
    drift: { ...config, Comment: "drift", MatchType: "exact" as const },
    // Leaves out Comment and MatchType, so that the update clears them.
    changed: { ...config, Hostname: `${prefix}-changed.internal` },
  };
};
