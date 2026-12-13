---
"@notation/reconciler": patch
---

Fixed the first deploy of a cycle whose placeholder produces a credential that a new resource outside the cycle takes. When deploy updated the placeholder with its full params, it treated the new resource as one that needed a new value, though it still held the value that the placeholder's create returned. Without `rotate` the deploy failed with an UnobtainableCredentialError, and with `rotate` it rotated the credential on every pass until the cycle failed to settle. Deploy now gives the resource the value it holds.
