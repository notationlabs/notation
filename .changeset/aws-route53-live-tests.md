---
"@notation/aws": minor
---

Mark `AmazonRoute53HostedZone`, `AmazonRoute53ResourceRecordSet`, `AmazonRoute53CidrCollection`, `AmazonRoute53ReusableDelegationSet` and `Route53TrafficPolicyVersion` as tested, because their live tests now pass. The docs of Route 53 say what the tests cover. Deploy still refuses to replace them, unless you accept the loss with `--override-loss-protection`.

The tests found these problems, which are fixed:

- The type of `AmazonRoute53ResourceRecordSet` didn't accept `SetIdentifier`, so TypeScript code couldn't use a routing policy.
- Deploy didn't notice if someone deleted a `Route53TrafficPolicyVersion` or removed its comment. `Comment` is now optional. The identity that deploys needs `route53:ListTrafficPolicyVersions` in place of `route53:GetTrafficPolicy`.
- `AmazonRoute53ReusableDelegationSet` has no `CallerReference` anymore. Route 53 never accepts the same one twice, so deploy couldn't create a deleted set again. Deploy now generates a new one for each set.
