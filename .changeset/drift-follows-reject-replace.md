---
"@notation/core": patch
---

If someone changes a fixed setting outside deploy, plan and deploy no longer replace a resource whose `rejectReplace` refuses that change. They fail, and the error names the setting.
