import { TunnelVirtualNetwork } from "src/resources/tunnels";

export const example = (prefix: string) => {
  // A network of its own keeps the test's addresses away from other targets.
  const network = new TunnelVirtualNetwork("network", {
    config: { VirtualNetworkName: prefix, Comment: "" },
  });
  const virtual_network_id = network.outputRef("VirtualNetworkId");
  const ipv4 = { ip_addr: "10.213.9.7", virtual_network_id };
  const ipv6 = { ip_addr: "fd00:213:9::7", virtual_network_id };
  return {
    config: { Hostname: prefix, Ip: { ipv4 }, Tags: { env: "staging" } },
    drift: {
      Hostname: `${prefix}-drift`,
      Ip: { ipv4, ipv6 },
      Tags: { env: "drift" },
    },
    // Leaves out Tags and ipv4, so that the update clears them.
    changed: { Hostname: `${prefix}-changed`, Ip: { ipv6 } },
  };
};
