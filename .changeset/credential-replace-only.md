---
"@notation/reconciler": patch
"@notation/resource": patch
---

Plan and deploy now fail when a credential is placed in a param that only a replace changes: one that is `immutable`, `primaryKey` or `secondaryKey`, or any param of a resource without `update`. This covers config and contributions. Before, each new version of the credential replaced the resource that took it, also one that held data, and a rotation for any other consumer of the credential made a new version. With `rejectReplace` on the param, the replace failed after the rotation had revoked the resource's value. An existing config of this kind now fails at plan with an error such as `worker cannot take the credential Value of token in name: name is a param that only a replace changes, and each new value of the credential would replace worker. Take the credential in a param that an update can change.` Move the credential to a param that an update can change.
