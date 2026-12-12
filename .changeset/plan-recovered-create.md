---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed plan not showing that deploy may delete the resource of an unfinished create. If a deploy stops during a create, and the code then changes the key or another field that forces a replace, the next deploy finds the resource and replaces it. Plan showed only a create. It now shows a replace that may be made, with `mayTakeOver` set.
