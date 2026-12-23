# Simulator

The simulator is an experiment. It isn't part of the `notation` CLI, and there is nothing like it in TypeScript.

`sim` runs a function on your machine, then runs the functions that receive its messages:

```text
$ sim checkout '{"id":"1","item":"tea"}'
checkout {"id":"1","item":"tea"}
  send   sqs-queue:orders {"id":"1","item":"tea"}
  return 200 {"item":"tea","status":"accepted"}

ship {"id":"1","item":"tea"}
  return {"item":"tea","status":"shipped"}
```

It finds the receivers in the infrastructure that you declared. It doesn't need a deploy.

If a function fails, `sim` does what the API or the queue would do. Order a `cake` to get a 409, or a `piano` to see a message fail until it reaches `failed-orders`. Retries run immediately, but on AWS each one waits for the queue's visibility timeout.

To run a function, `sim` writes a small program that provides its services:

```blood
provide { shop.Orders.Sim } { shop.runtime.checkout.handle(call.event) }
```

`Orders.Sim` and `checkout.handle` come from the derives. `Orders.Sim` records the message, and the real queue would send it. The workspace has to list `<app>/.notation/*` as a member, because `sim` puts the program there while it runs.

Values that a function writes to a store are kept in `.notation/sim.json`, so the next run can read them.

The [Simulator tab](/#simulator) of the playground draws the messages as they move. Click a function to run it.
