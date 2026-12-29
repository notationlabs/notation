---
"@notation/core": minor
"@notation/cli": minor
---

`plan`, `deploy`, `watch` and `destroy` stop if the shared state store has no records of the stage while the local database has some. Before, switching a deployed stage to a shared store made the next deploy create every resource again. The message says how to go on.
