---
"@notation/core": minor
---

Deploy now reads a resource before it updates it, and the plan shows each setting that the update sets back.

**Before, an update could undo a change from outside your code without showing it in the plan.** For example, someone adds a rule to a firewall in the console, and your code then changes only its description. The update removed the rule, and the plan showed only the description. The same happened after a deploy that stopped before its last read of a resource.

- A plan makes one more read for each resource that it updates.
- If that read fails, plan and deploy stop before they change the resource. To update it anyway, deploy with `--no-drift-detection`.
- If someone deleted a resource that also changed in your code, the plan shows that deploy creates it again.
