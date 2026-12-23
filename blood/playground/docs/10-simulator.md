# Simulator

The simulator is an experiment. It isn't part of the `notation` CLI, and there is nothing like it in TypeScript.

`sim` runs a function on your machine, then runs the functions that receive its messages:

```text
$ sim checkout '{"id":"1","item":"tea"}'
checkout {"id":"1","item":"tea"}
  send   sqs-queue:orders {"id":"1","item":"tea"}
  return {"item":"tea","status":"accepted"}

ship {"id":"1","item":"tea"}
  return {"item":"tea","status":"shipped"}
```

It runs your code, and it finds the receivers in the infrastructure that you declared. It doesn't need a deploy.

Values that a function writes to a store are kept in `.notation/sim.json`, so the next run can read them.

The [Simulator tab](/#simulator) of the playground draws the messages as they move. Click a function to run it.
