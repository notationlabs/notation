---
"@notation/aws": minor
---

Add 12 optional AWS resources. Install the package of each service that you use, and import its classes from `@notation/aws/resources/<service>`:

- Amazon VPC Lattice (`vpc-lattice`): `VPCLatticeServiceNetwork`, `VPCLatticeService`, `VPCLatticeListener`, `VPCLatticeRule`, `VPCLatticeTargetGroup` for Lambda functions, `VPCLatticeResourceGateway`, `VPCLatticeResourceConfiguration` and `VPCLatticeDomainVerification`
- AWS Network Firewall (`network-firewall`): `NetworkFirewallFirewallPolicy`, `NetworkFirewallFirewallPolicyV2`, `NetworkFirewallTLSInspectionConfiguration` and `NetworkFirewallContainerAssociation`

They are all **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
