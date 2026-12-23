# Stores

`cloudflare.kv` declares a Workers KV namespace. The type says what its values are:

```blood
let counts = cloudflare.kv<u64>(.{ id: "view-counts" })
```

A Worker that takes the store reads and writes `u64` values, so it doesn't parse JSON:

```blood
let count = (counts.get(visit.page) ?? 0) + 1
counts.put(visit.page, count)
```

`get` needs `cloudflare.Kv.Read`, and `put` needs `cloudflare.Kv.Write`.
