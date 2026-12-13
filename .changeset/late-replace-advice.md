---
"@notation/reconciler": patch
---

Made two deploy errors say what to do when deploying again does not help. When deploy refuses a replace that it decided only after it applied the resource, the error still says to deploy again, and now adds that if the next deploy fails the same way, the configuration or the dependency has to change so that the resource takes the output in a param that an update can change. When deploy cannot order the changes because a retired instance is left from a failed deploy, the error now says that the deploy of the previous version can report a failure and still delete the retired instance.
