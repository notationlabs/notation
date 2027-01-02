---
"@notation/aws": minor
---

Add 3 resources for optional AWS services. All of them are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version. Install the blueprint package of a service, such as `@notation/blueprints-aws-shield`, and import its classes from the path of the service, such as `@notation/aws/resources/shield`:

- `shield`: `ShieldProtectionGroup`
- `support-app`: `SupportAppSlackChannelConfiguration`
- `xray`: `XRayGroup`
