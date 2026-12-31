import { randomBytes } from "node:crypto";
import { Tunnel, TunnelVirtualNetwork } from "src/resources/tunnels";

const secret = randomBytes(32).toString("base64");

export const example = (prefix: string) => {
  const tunnel = new Tunnel("tunnel", {
    config: { TunnelName: prefix, TunnelSecret: secret },
  });
  // A network of its own keeps the test's addresses away from other routes.
  const network = new TunnelVirtualNetwork("network", {
    config: { VirtualNetworkName: prefix, Comment: "" },
  });
  const config = {
    Network: "10.213.7.0/24",
    TunnelId: tunnel.outputRef("TunnelId"),
    VirtualNetworkId: network.outputRef("VirtualNetworkId"),
  };
  return {
    config: { ...config, Comment: "staging" },
    drift: { ...config, Comment: "drift" },
    // Leaves out Comment, so that the update clears it.
    changed: { ...config, Network: "fd00:213:7::/64" },
  };
};
