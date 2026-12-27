# Assigning physical names

Each native provider describes a generated field with a `notation.NameRule`. The rule carries the parameter name, provider length limit, prefix and ending. A provider may select a different ending from the original configuration, as SQS does for FIFO queues.

## Assign the name once

`name_body` in `blood/packages/notation/resource.blood` computes the bounded prefix from the app, stage and logical ID. `generated_name` in `engine.blood` appends four random bytes as eight hex digits and adds the ending. See the [formats and limits](../reference/physical-names.md).

`assign_names` uses the original parameters for every rule. Assigning one name cannot change the input used to compute another rule's ending. Once the names are ready, `fill_names` resolves references to them inside other fields.

## Record the choice

The creating record needs to contain the chosen name before the provider call. Consider a timeout after creating a function. The next deployment can look for that name to establish what happened. Choosing a new random value at the start of the retry would leave the first function untracked.

An existing instance keeps its name. A create-first replacement has a new instance and can coexist with the previous one. Follow both keys through the [retirement path](./recovery.md) before removing the old instance.

## Distinguish the two suffixes

The random part of the physical name and the `instanceHash` in a plan are both short hexadecimal strings. They serve different purposes. The former contributes to a name in the provider. The latter identifies the deployment and recorded key for a command-line override. Take the hash from the most recent plan.
