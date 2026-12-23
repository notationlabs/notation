# Stores

`cloudflare.kv` declares a Workers KV namespace. The type says what its values are:

```blood
let receipts = cloudflare.kv<Receipt>(.{ id: "receipts" })
```

A function that takes the store reads and writes `Receipt` values, so it doesn't parse JSON:

```blood
receipts.put(order.id, receipt)

if receipts.get(order.id) is .Some(receipt) {
    // ...
}
```

`put` needs `cloudflare.Kv.Write`, and `get` needs `cloudflare.Kv.Read`.
