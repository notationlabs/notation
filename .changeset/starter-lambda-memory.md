---
"create-notation": patch
---

The starter's Lambda function uses Lambda's default memory of 128 MB. The starter used to set `memory: 64`, which is below Lambda's minimum, so AWS refuses to create the function. In an existing project, delete `memory: 64` from `runtime/todos.ts`.
