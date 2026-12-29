---
"@notation/core": minor
---

`serveRequests` answers requests in a `{ call, request }` envelope at the same time, and puts the number of the call in the reply. Requests without an envelope still get their replies in order. In a session of `serveGraph`, each request has its own outputs of the resources.
