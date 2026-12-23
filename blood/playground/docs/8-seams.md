# How it works

The infra program and the CLI are separate programs, and they exchange JSON:

```text
notation plan   ── stage ──────────▶  shop
                ◀── manifest ───────

notation call   ── stage, event ───▶  shop runs checkout
                ◀── reply, effects ──

notation deploy ── manifest ───────▶  engine (not built)
```

The **manifest** lists the resources and the links between them. `notation plan --json` prints it.

An **effect** is something that a function did, such as a write to a store. On your machine, `aws.Queue.Send` records the effect and the CLI passes the message on. In the cloud, `aws.Queue.Send` will call SQS. The function is the same in both cases.

## Not built yet

- The engine, so `deploy` creates nothing.
- Builds for Workers and Lambda.
- Functions with a `fails` row. The derive refuses them.
