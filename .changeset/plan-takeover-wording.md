---
"@notation/cli": patch
---

Fixed plan's wording for a resource whose create an earlier deploy did not finish. When a field that forces a replace may have changed, plan said that deploy replaces the resource if that create made it. Deploy replaces it only when the field also differs from what deploy finds, so plan now says that.
