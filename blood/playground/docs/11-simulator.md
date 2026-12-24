# Simulator

The simulator is an experiment. It isn't part of the `notation` CLI, and there is nothing like it in TypeScript.

`sim` sends a request to the app on your machine. It runs the function that the route calls, then the functions that receive its messages:

```text
$ sim POST /orders '{"id":"1","item":"tea"}'
checkout POST /orders {"id":"1","item":"tea"}
  send   sqs-queue:orders {"id":"1","item":"tea"}
  return 200 {"item":"tea","status":"accepted"}

ship {"id":"1","item":"tea"}
  return {"item":"tea","status":"shipped"}
```

It finds the routes and the receivers in the infrastructure that you declared. It doesn't need a deploy.

| Command | What it does |
|---|---|
| `sim GET '/prices/tea?quantity=2'` | Sends a request to the API |
| `sim GET 'views-count?page=/'` | Sends a request to the Worker `views-count` |
| `sim ship '{"id":"1","item":"tea"}'` | Runs a function that takes only a body |

`-H 'X-Tenant: acme'` adds a header.

If a function fails, `sim` does what the API or the queue would do. Order a `cake` to get a 409, or a `piano` to see a message fail until it reaches `failed-orders`. Retries run immediately, but on AWS each one waits for the queue's visibility timeout.

To run a function, `sim` writes a small program that provides its services:

```blood
provide { shop.Orders.Sim } { shop.runtime.checkout.handle(call.request) }
```

`Orders.Sim` and `checkout.handle` come from the derives. `Orders.Sim` records the message, and the real queue would send it. The workspace has to list `<app>/.notation/*` as a member, because `sim` puts the program there while it runs.

Values that a function writes to a store are kept in `.notation/sim.json`, so the next run can read them.

The [Simulator tab](/#simulator) of the playground draws the messages as they move. Click a function to run it.
