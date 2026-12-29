---
"@notation/aws": patch
---

Check the deployment lock before AWS changes and before retries through the Smithy Node transport. With other transports, pass the deployment’s abort signal to the SDK to stop retries when the lock check expires.
