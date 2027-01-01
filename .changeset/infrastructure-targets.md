---
"@notation/cloudflare": minor
---

Add `infrastructureTargets.InfrastructureTarget` to `@notation/cloudflare/resources`. It manages the servers that users reach through Cloudflare Access for Infrastructure, by IP address or by hostname. Deploy changes a target in place, and replaces it when its `TargetType` changes. It never takes over an existing target. The API token needs the Zero Trust Write permission.
