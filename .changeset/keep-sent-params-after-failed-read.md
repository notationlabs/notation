---
"@notation/core": patch
---

After a destroy that failed, or a create or update whose result deploy couldn't read, the record keeps the params that deploy sent. Before, it took over changes that someone else made in the meantime, and an update of a resource could mistake them for settings of your code. The next deploy still finds and repairs such changes as drift.
