---
"@notation/reconciler": patch
---

The consumers of a credential that deploy can rotate now take their turns in batches. Consumers that do not depend on each other decide at once, apply what needs no new value, and then share a single rotation. With 50 consumers and the default concurrency, a deploy that updates them takes about a quarter of the time. A failure of any consumer in a batch stops the batch's rotation, so a consumer that needs a new value is left for the next deploy more often than before.
