---
"@notation/cli": minor
---

`destroy` asks before it deletes anything. If it can't ask, such as in CI or when an agent runs it, it stops, changes nothing and prints the command with `--yes`.

Output is text unless you pass `--json`, also through a pipe. Before, output that didn't go to a terminal was JSON. Pass `--json` in scripts that read it. `notation plan --json` now prints an event on each line, as `deploy --json` does. Each resource is a `plan.resource` event, and the last event is `plan.finished`. `--json --pretty` indents the events.

The exit code says what happened. 0 means that it worked, 1 that it failed and may have changed something, 2 that it stopped before it changed anything, and 3 that it needs approval. A deploy that creates the state store and then stops exits with 1, and says that it created the store.

Questions use a yes/no switch, and Notation doesn't ask a coding agent anything. The help starts with the commands that you need first.
