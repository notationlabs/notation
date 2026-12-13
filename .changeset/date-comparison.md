---
"@notation/resource": patch
"@notation/aws": minor
---

Plan and deploy compare Dates by their instant. Before, two Dates with the same instant on an immutable param, or on an immutable output after an update, counted as changed, and a change from a Date to an object was missed. Maps, Sets and Errors are now compared by their members and messages: before, any two Maps, any two Sets or any two Errors counted as equal. The diff that plan shows has a Date as its ISO timestamp, a Map as its `[key, value]` pairs, a Set as a list and an Error as its message, not as `{}`.

`Api.CreatedDate` and `LambdaIamRole.CreateDate` are now immutable, following the blueprints that prove that no update changes them. `~state` can read them.
