---
"@notation/cloudflare": minor
---

Add `tunnels.Tunnel`, `tunnels.TunnelVirtualNetwork`, `tunnels.TunnelRoute` and `tunnels.TunnelHostnameRoute` to `@notation/cloudflare/resources`. They manage Cloudflare tunnels, and the private address ranges and hostnames that the tunnels serve. Deploy changes them in place and never takes over an existing one. It refuses to replace a tunnel or a virtual network, because that would delete its ID. A Blood app declares the same resources with `notation.cloudflare.tunnel` and the functions beside it. The API token needs the Cloudflare Tunnel Write permission.
