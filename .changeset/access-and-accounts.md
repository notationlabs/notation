---
"@notation/cloudflare": minor
---

Add `access.AccessGroup` to `@notation/cloudflare/resources`, which manages a set of Access rules that several policies share. Deploy changes the name and the rules in place, and outputs the `GroupId`. It refuses to replace a group, because that would delete the ID that policies use. The API token needs the Access: Groups Write permission.

Also add these Untested resources. Notation refuses to replace them.

- `access.AccessTag`, `access.AccessCertificate`, `access.AccessApplicationCa`, `access.AccessIdpFederationGrant` and `access.AccessUserPopulation`
- `accounts.AccountOauthClient`, `accounts.AccountResourceGroup` and `accounts.AccountUserGroupMember`

A Blood app declares some of them with `access_certificate`, `access_idp_federation_grant`, `access_user_population`, `account_oauth_client` and `account_resource_group` of `notation.cloudflare`.
