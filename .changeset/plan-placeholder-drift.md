---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed plan leaving out a replace of a resource in a dependency cycle. Deploy reads the resource that it applies first in a cycle for drift, also when the code changes it. If that resource was gone, or a param that forces a replace had changed outside notation, deploy created it again, and replaced the resources that use it. Plan showed only an update. It now reads the resource too and shows the replaces.
