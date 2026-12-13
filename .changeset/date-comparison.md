---
"@notation/resource": patch
"@notation/aws": minor
---

Plan and deploy compare Dates by their instant. Before, two Dates with the same instant on an immutable param, or on an immutable output after an update, counted as changed, and a change from a Date to an object was missed. The diff that plan shows has a Date as its ISO timestamp, not as `{}`.

`Api.CreatedDate` and `LambdaIamRole.CreateDate` are now immutable, following the blueprints that prove that no update changes them. `~state` can read them.
