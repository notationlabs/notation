---
"@notation/aws": minor
---

Add more resources of optional AWS services. Install the blueprint package of a service, such as `@notation/blueprints-aws-rolesanywhere`, and import its resources from `@notation/aws/resources/<service>`:

- `quicksight`: `QuickSightFolder`, `QuickSightDataSet`, `QuickSightTemplate`, `QuickSightTheme` and `QuickSightAgent`
- `networkmanager`: `NetworkManagerLinkAssociation`, `NetworkManagerTransitGatewayRegistration`, `NetworkManagerCustomerGatewayAssociation`, `NetworkManagerTransitGatewayConnectPeerAssociation`, `NetworkManagerConnectPeerAssociation` and `NetworkManagerAttachmentRoutingPolicyLabel`
- `direct-connect`: `DirectConnectConnection`
- `rolesanywhere`: `RolesAnywhereTrustAnchor` and `RolesAnywhereProfile`
- `identitystore`: `IdentityStoreGroup`

All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
