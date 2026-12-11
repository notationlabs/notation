---
"@notation/reconciler": patch
---

Fixed a resource that takes a credential keeping an old value after deploy took it over. When deploy found a resource that it had not created, such as one whose create was never recorded, it recorded the current version of the credential, although a read cannot show which value the resource holds. Later deploys then found nothing to change. Deploy now updates the resource with the value after it takes it over. A credential in a param that only a replace changes is recorded as before, so that deploy does not replace a resource that may hold the right value.
