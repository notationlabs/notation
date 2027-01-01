---
"@notation/cloudflare": minor
---

Add the namespace `devices` to `@notation/cloudflare/resources`, for devices that run the Cloudflare One Client. It has `DevicesDeploymentGroup`, `DevicesIpProfile`, `DevicesManagedNetwork`, `DevicesPostureRule`, `DevicesTunnelHostname` and `DevicesWarpSubnet`. They are untested, so deploy changes them in place but refuses to replace them. A Blood app can declare all of them except posture rules. The API token needs the Zero Trust Write permission, and Cloudflare One Networks Write for subnets.
