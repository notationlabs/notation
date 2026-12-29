---
"@notation/core": minor
---

`serveRequests` answers requests in a `{ call, request }` envelope at the same time, and puts the number of the call in the reply. Requests without an envelope still get their replies in order. In a session of `serveGraph`, each request has its own outputs of the resources. A params request fails if the params read the output of a resource in `evaluation.unfinished`.
