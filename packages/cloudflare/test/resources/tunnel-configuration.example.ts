import { randomBytes } from "node:crypto";
import { Tunnel } from "src/resources/tunnels";

const secret = randomBytes(32).toString("base64");

// The tunnel has no connector and the hostnames have no DNS records, so no
// traffic reaches these rules.
export const example = (prefix: string) => {
  const tunnel = new Tunnel("tunnel", {
    config: {
      TunnelName: prefix,
      TunnelSecret: secret,
      ConfigSrc: "cloudflare",
    },
  });
  const key = { TunnelId: tunnel.outputRef("TunnelId") };
  const last = { service: "http_status:404" };
  return {
    config: {
      ...key,
      Ingress: [
        {
          hostname: `${prefix}.example.com`,
          path: "^/api",
          service: "http://localhost:8000",
          originRequest: { noTLSVerify: false, connectTimeout: 10 },
        },
        { hostname: "*.example.com", service: "https://localhost:8443" },
        last,
      ],
      OriginRequest: { httpHostHeader: "app.internal" },
    },
    drift: {
      ...key,
      Ingress: [
        { hostname: "drift.example.com", service: "ssh://db:22" },
        last,
      ],
    },
    // Leaves out OriginRequest, so that the update removes it.
    changed: {
      ...key,
      Ingress: [
        {
          hostname: `${prefix}-changed.example.com`,
          service: "http://localhost:9000",
        },
        last,
      ],
    },
  };
};
