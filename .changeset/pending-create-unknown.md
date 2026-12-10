---
"@notation/reconciler": patch
---

A create that made the resource and then stayed pending until it ran out of attempts no longer leaves the resource orphaned. Such a create, such as an `R2CustomDomain` that waits for its certificate or a `WorkerScript` that waits for its deployment, now keeps its "creating" record, and its error says that the create remained pending, that the resource may exist, and that the next deploy checks for it. The next deploy reads the resource and takes it over. Before, the create cleared the record, so the next deploy created the resource again and failed because it exists. A create counts as having made the resource when its last pending attempt carried a callback context. A create that stays pending with no callback context, such as one that is rate limited, made nothing, and still writes back the record that it started from.
