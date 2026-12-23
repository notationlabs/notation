# CLI

Run the CLI in the folder that has `package.blood`.

| Command | What it does |
|---|---|
| `notation plan` | Lists the app's resources |
| `notation call <function> <event>` | Runs a function on your machine |
| `notation deploy` | Not built yet |

`--stage prod` uses another stage, and `--json` prints JSON.

## Call

`notation call` runs your code. It keeps what the function writes, and it runs the functions that receive its messages:

```text
$ notation call checkout '{"id":"1","item":"tea"}'
checkout {"id":"1","item":"tea"}
  write  receipts/1 {"item":"tea","status":"accepted"}
  send   orders {"id":"1","item":"tea"}
  return {"item":"tea","status":"accepted"}

ship {"id":"1","item":"tea"}
  write  receipts/1 {"item":"tea","status":"shipped"}
  return {"item":"tea","status":"shipped"}
```

The next call can read what this one wrote. The values are in `.notation/store.json`.
