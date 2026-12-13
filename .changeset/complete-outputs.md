---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed deploy replacing a resource that plan showed as unchanged. After a credential rotation, deploy updates the resources that took the old value while it applies others. A resource that read an output during such an update could find it missing, such as the ARN of a Lambda function, and was then deleted and created again with the wrong value. Deploy now keeps the outputs from before an update or a replace until it has read all of the new ones. It also reads a resource in a dependency cycle again if its state record lacks an output that the others in the cycle take.
