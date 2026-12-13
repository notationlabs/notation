---
"@notation/reconciler": patch
---

Fixed deploy refusing every later deploy after a failed read, when a resource that refuses to be replaced takes an output that was not read. Deploy assumed that the output had changed, refused the replace before it made any change, and so never finished the read. It now finishes the read first, and refuses the replace only if the value did change. The other resources are deployed.
