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

`-H 'X-Tenant: acme'` adds a header. Use `-H 'Cookie: sid=abc'` for cookies and `--base64` for an encoded body.

## Check a cross-origin request

For the [CORS configuration](/docs/apis) with `https://shop.example.org`, try a browser's preflight.

```sh
sim OPTIONS /orders --api shop \
  -H 'Origin: https://shop.example.org' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type'
```

The gateway answers with 204 without calling the handler. Look for `access-control-allow-origin` in the response. Change the origin to one outside the list and the status stays 204, with no allow headers. For a normal request, send just the `Origin` header.

Use `--api` with the ID from `aws.api` when more than one API can answer the request.

## Try a protected route

In `examples/orders`, give the authorizer test claims. Use invented values here. The simulator doesn't verify signatures or contact the identity provider.

```sh
sim GET /profile --claims '{"sub":"ann","cognito:groups":["members"]}'
sim POST /orders '{"total":52500,"address":{"street":"A","country":"FR"}}' --claims '{"sub":"ann","scope":"orders:write"}'
```

The simulator supplies the route's issuer and first audience if you leave them out. It checks any `iss`, `aud`, `client_id`, `exp`, `nbf` and `iat` you give it. A protected route returns 401 for missing or invalid credentials and 403 for missing scopes. Only `--claims` supplies the test identity. An Authorization header alone can't do it.

## Events

The order above reaches `fulfil` and `review`. A British order skips `review`. When `fulfil` publishes `OrderShipped`, the simulator calls `tell_customer`.

To try an outside event or trigger one scheduled call yourself, use the bus or schedule ID. In `examples/orders` you can run both of these.

```sh
sim event default '{"source":"aws.s3","detail-type":"Object Created","detail":{"object":{"key":"invoice.pdf"}}}'
sim tick digest 2030-12-24T09:00:00Z
```

`sim event` matches the enabled rules on that bus. It uses `local` for the region and `000000000000` for the account unless you supply those fields in the event. `sim tick` runs the target once with the time you supply, or the current time. It doesn't wait for the next scheduled minute. Both commands deliver immediately and omit AWS's asynchronous retries.

## Deliveries

If a function fails, `sim` does what the API or the queue would do. Order a `cake` to get a 409, or a `piano` to see a message fail until it reaches `orders-failed`. Retries run immediately, but on AWS each one waits for the queue's visibility timeout.

The simulator builds one program and passes each new call to it over stdin. The program provides the services for the function:

```blood
provide { shop.Orders.Sim } { shop.runtime.checkout.handle(call.request) }
```

`Orders.Sim` and `checkout.handle` come from the derives. `Orders.Sim` records the message, and the real queue would send it. The workspace has to list `<app>/.notation/*` as a member, because `sim` puts the program there while it runs.

On its first run, `sim` fills `.notation/sim.json` with the KV values declared by the app. Later runs read that file, including changes and deletions made by handlers.

For a Worker with `cloudflare.Env`, `sim` supplies literal text, JSON and KV bindings. A fetch or RPC call to another Blood Worker or a named Durable Object runs its handler with that handler's own bindings. The trace shows the call and the reply. A write in either handler is visible to both. The simulator stops a chain at 16 nested calls or 100 calls per request.

To send a request directly to a [Durable Object](/docs/stores) written in Blood, include the namespace ID and object name.

```sh
sim GET object:visits:alice/
sim GET object:visits:bob/
```

Their keys live separately in `.notation/sim.json`. A direct call sees the same keys as a call through a Worker. Use workerd for SQL, secrets, R2, deployed outputs or JavaScript handlers. The simulator stops when a call needs one of them.

Pass [RPC arguments](/docs/functions) in order as a JSON array. For an object, put the name between the namespace and the method.

```sh
sim rpc:service:add '[20,22]'
sim rpc:object:visits:alice:seen '[]'
```

Use `sim tail:logger '[{"outcome":"ok","logs":[],"exceptions":[]}]'` to supply a batch of trace events. Run the Workers in workerd to exercise automatic delivery.

The [Simulator tab](/#simulator) of the playground draws the messages as they move. Click a function to run it.
