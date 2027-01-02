---
"@notation/aws": minor
---

Mark 12 EC2 resources as tested, because their live tests now pass: `EC2KeyPair`, `EC2DhcpOptions`, `EC2DhcpOptionsAssociation`, `EC2NetworkAcl`, `EC2NetworkAclEntry`, `EC2EgressOnlyInternetGateway`, `EC2ManagedPrefixList`, `EC2NetworkInterface`, `EC2PlacementGroup`, `EC2VpcCidrBlockAssociation`, `EC2VpcPeeringConnection` and `EC2FlowLog`. The EC2 page says what the tests cover. None of them has a Blood version.

The tests found these problems, which are fixed:

- **Deploy took over an existing `EC2VpcPeeringConnection` between the same VPCs, also an active one, so a later destroy deleted it.** The same happened with an `EC2NetworkAclEntry` or `EC2Route` that was the same as an existing one. Deploy now fails if one of them already exists.
- Destroy failed for an `EC2VpcPeeringConnection` that the other owner had rejected, and for an `EC2EgressOnlyInternetGateway` that someone had already deleted.
- Deploy couldn't create or update an `EC2NetworkInterface` with changes to both its addresses and its prefixes.

Deploy can now replace an `EC2PlacementGroup` that has no instances. It still refuses to replace the other 11, because that would cut off traffic or access, or lose addresses or records.
