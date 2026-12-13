---
"@notation/reconciler": patch
---

Fixed deploy not reporting that an update changed an output whose schema says that it is immutable, when the read after the update also lacked a required output. Deploy recorded the changed value before it had compared it, so the next deploy found no difference. It now reports the change once the read is complete.
