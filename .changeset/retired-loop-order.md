---
"@notation/reconciler": patch
---

Fixed deploy getting stuck on the replaced instances of a cycle's members. When a deploy replaced two members of a cycle and both replacements were created first, the cleanup deleted the old instances in the order they were stored. If that put first an instance that the other still used, and the other's type blocks that delete, the provider refused it, and every later deploy tried the same order. The cleanup now deletes first the instance that blocks the delete of the other.
