---
"@notation/aws": patch
---

Deploy now waits and tries a call again when AWS refuses it for too many requests, also if AWS's documentation doesn't list that error for the call. Before, such an answer could stop a deploy, for example while it read a `Route53TrafficPolicyVersion`.
