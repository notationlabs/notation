---
"@notation/aws": minor
---

Add six optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-networkmanager`, and import its resources from `@notation/aws/resources/<service>`:

- `networkmanager`: `NetworkManagerGlobalNetwork`, `NetworkManagerSite`, `NetworkManagerLink`, `NetworkManagerDevice`, `NetworkManagerConnection`, `NetworkManagerCoreNetwork`, `NetworkManagerCoreNetworkPrefixListAssociation`, `NetworkManagerTransitGatewayPeering`, `NetworkManagerConnectPeer`, `NetworkManagerContextStore`, `NetworkManagerSseConnect` and `NetworkManagerSseConnectTransitGatewayAttachment`
- `global-accelerator`: `GlobalAcceleratorListener`, `GlobalAcceleratorEndpointGroup`, `GlobalAcceleratorCustomRoutingListener` and `GlobalAcceleratorCustomRoutingEndpointGroup`
- `vpc-lattice`: `VPCLatticeServiceNetworkServiceAssociation`, `VPCLatticeServiceNetworkVpcAssociation`, `VPCLatticeServiceNetworkResourceAssociation` and `VPCLatticeAccessLogSubscription`
- `network-firewall`: `NetworkFirewallVpcEndpointAssociation`
- `networkmonitor`: `NetworkMonitorMonitor` and `NetworkMonitorProbe`
- `oam`: `OAMSink` and `OAMLink`

All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
