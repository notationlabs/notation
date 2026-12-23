# :api-gateway: APIs

`aws.api` declares an HTTP API in API Gateway. Each route sends requests to a Lambda function:

```blood
let api = aws.api(.{ id: "shop" })
api.post("/orders", runtime.checkout.lambda())
```

The methods are `get`, `post`, `put`, `patch` and `delete`. A function can have several routes:

```blood
let todos = runtime.list.lambda()
api.get("/todos", todos)
api.get("/todos/count", todos)
```
