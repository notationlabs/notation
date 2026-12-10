---
"@notation/cli": minor
---

Remove `--execution-id` from `deploy` and `destroy`, and the "To resume after a crash, run …" line that they printed. After a deploy or destroy stops partway, run the same command again: it skips the resources that finished and takes over a create that was cut off. Ctrl-C (`SIGINT`) and `SIGTERM` now release the deployment hold before the process exits, so a re-run starts at once. After a crash, a re-run waits up to 60 seconds for the old run's lease on the hold to expire, and no longer waits forever. The waiting message now ends with "If that run has stopped, this run starts within 60s." `watch` no longer passes an execution ID to its deploy process.
