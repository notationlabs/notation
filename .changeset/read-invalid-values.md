---
"@notation/reconciler": minor
---

A read whose field fails the resource's schema no longer fails the plan or the deploy. Deploy warns about each such field, such as `! read lambda:orders:log-group aws/lambda/LambdaLogGroup returned an invalid retentionInDays (...)`, and emits a `reconciler.read.invalid-value` event. Drift then compares the field with the config. When the resource can update the field, deploy plans an update that sets it to the config's value. When changing the field would replace the resource, drift skips the field, so an invalid value never replaces a resource. The read's value is saved in the state's output.

When an operation fails with an error of a Blueprints client, or an error whose chain of `cause` has one, deploy prints the call that failed below the error, such as `Cloudflare POST /accounts/abc/r2/buckets (status 409, code 10004)`. The `reconciler.operation.lifecycle` event of the error has the call's details in `errorCall`.
