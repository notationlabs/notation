---
"@notation/aws": minor
---

Mark 9 IAM resources as tested, because their live tests now pass: `IAMUserPolicyAttachment`, `IAMGroupPolicyAttachment`, `IAMGroupMembership`, `IAMPolicyVersion`, `IAMAccessKey`, `IAMSSHPublicKey`, `IAMOpenIdConnectProvider`, `IAMSamlProvider` and `IAMServiceLinkedRole`. The IAM page says what the tests cover.

- Deploy still refuses to replace them, because users, apps or AWS services would lose access. The error now says what to do instead. To replace one anyway, pass `--override-loss-protection` with `--replace`.
- Deploy now replaces an `IAMPolicyVersion` whose document or policy changes. IAM refuses to delete the default version, so nobody loses access.
- A destroy of an `IAMServiceLinkedRole` could fail with "Cannot find deletion status for given id", because IAM can take a moment to find the deletion that it started. Deploy now waits for it.
