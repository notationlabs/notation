---
"@notation/reconciler": patch
---

Fixed plan leaving out replaces that deploy could make. An update can change an output of a resource, and another resource can take that output in a param that forces a replace. Plan used the old output and showed no change. It now shows the second resource with "unknown, may force replacement", and also the resources that deploy would delete or replace because of it. This includes a param of the updated resource, as the provider can return another value than the one that deploy sent.

A plan can now show more possible changes after an update. An output or param whose schema says that it is immutable is not affected.
