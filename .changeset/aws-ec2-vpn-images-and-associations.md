---
"@notation/aws": minor
---

Add 10 resources of Amazon EC2. Import them from `@notation/aws/resources/ec2`:

- `EC2ClientVpnEndpoint`, `EC2ClientVpnRoute` and `EC2ClientVpnAuthorizationRule`
- `EC2DhcpOptionsAssociation`, `EC2ElasticIpAssociation` and `EC2TransitGatewayRouteTableAssociation`
- `EC2EgressOnlyInternetGateway`
- `EC2Image`, which doesn't reboot the instance unless you set `NoReboot: false`
- `EC2VerifiedAccessInstance` and `EC2VerifiedAccessGroup`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
