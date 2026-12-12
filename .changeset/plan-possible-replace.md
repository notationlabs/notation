---
"@notation/reconciler": patch
---

Fixed plan leaving out replaces that deploy could make. An update can change an output of a resource, and another resource can take that output in a param that forces a replace. Plan used the old output and showed no change. It now shows the second resource with "unknown, may force replacement", and also the resources that deploy would delete or replace because of it. Plan also shows a resource that takes a changed param of an updated resource with the new value.

A plan can now show more possible changes after an update. An output whose schema says that it is immutable is not affected.
