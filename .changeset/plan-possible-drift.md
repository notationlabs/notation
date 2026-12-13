---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed plan leaving out a replace that deploy could make because of drift. If a resource takes an output that an update of another resource may change, plan showed an update. But if the output did not change, deploy compared the resource with the provider, and replaced it if a field that only a replace can change had drifted. Plan now reads such a resource too, and shows the replace as "changed outside notation, may force replacement".
