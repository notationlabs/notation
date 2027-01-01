---
"@notation/cloudflare": minor
---

Add resources for seven Cloudflare services to `@notation/cloudflare/resources`. They are all **Untested**. They only follow Cloudflare's documentation, and deploy refuses to replace them.

- `apiShield.ApiShieldTokenRule`
- `cloudforceOne.CloudforceOneSkill`
- `customPages.CustomPagesAccountAsset` and `customPages.CustomPagesZoneAsset`
- `intel.IntelSinkholeIngress`
- `vulnerabilityScanner.VulnerabilityScannerCredentialSet`, `vulnerabilityScanner.VulnerabilityScannerCredential` and `vulnerabilityScanner.VulnerabilityScannerTargetEnvironment`
- `waitingRooms.WaitingRoom` and `waitingRooms.WaitingRoomEvent`
- `web3.Web3ContentListEntry`

A Blood app can declare all of them except the custom pages and the waiting rooms.
