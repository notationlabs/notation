---
"@notation/resource": minor
"@notation/reconciler": minor
"@notation/core": minor
"@notation/cli": minor
---

A resource's `create` can ask a person for a value, such as a token that only the provider's web page can make. Write `create` as an async generator and call `yield* ask({ page, instructions })`. `deploy` shows the instructions and reads the value without showing or saving it. Without a terminal, the resource fails and prints the instructions. The Blood engine fails the resource too, and names the TypeScript engine, which can ask.
