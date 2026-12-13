---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed a deploy that succeeded and left a resource with an old output of another resource. A credential rotation updates the resources that took the credential before, and that update can change an output, such as the `RevisionId` of a Lambda function. A resource that had read the output earlier in the same deploy kept the old value until the next deploy. Deploy now updates or replaces that resource again, and then the resources that read its outputs. Plan shows these changes. If deploy can replace a resource for this reason right after it created it, plan shows the resource as a replace and not as a create. If deploy cannot make the change at that point, for example because another resource blocks the delete for a replace, it fails for that resource, finishes the others, and says to deploy again.
