# AI Search

Cloudflare AI Search indexes your documents and websites, and answers questions about them. Each index is an instance. An instance that reads R2 or D1 needs a Cloudflare API token. Notation registers that token with AI Search.

> **`ai_search_token` is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would replace it, even if you approve the loss.

Deploying it requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **AI Search Write** permission on the account (see [Cloudflare Overview](./overview.md)).

Create an API token with the **AI Search Index Engine** permission in the Cloudflare dashboard. Set the environment variable `AI_SEARCH_KEY` to its value where you run deploy. Then call `notation.cloudflare.ai_search_token` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/search.blood]
pub fn declare_search() needs { notation.cloudflare.Infra } {
    let key = notation.env(id: "ai-search-key", key: "AI_SEARCH_KEY")
    let token = notation.cloudflare.ai_search_token(
        id: "search",
        token_name: "shop-search",
        cf_api_id: .Id("<ID of the API token>"),
        cf_api_key: key,
    )
}
```

`token.token_id()` is an [output](../../core/outputs-and-contributions.md) with the ID of the registration. Set it as the `token_id` of an instance.

Deploy changes the name and the credential in place. Cloudflare never returns the credential, so deploy doesn't notice if someone changed it outside Notation. Cloudflare doesn't say when instances start to use a new credential, so keep the old API token until they work with the new one.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the registration ID before they delete a token. Cloudflare refuses the delete while an instance uses the token.

If a deploy stops while it creates a token, the next deploy creates another one and prints a warning. Delete the one whose ID isn't `token_id()`. See [Recovery](../../core/recovery.md).

**Blood has no function for namespaces yet.** Use the [TypeScript resource](../../../../docs/providers/cloudflare/ai-search.md).

## Reference

`ai_search_token(options: AiSearchTokenOptions) -> AiSearchToken` declares `cloudflare/ai-search/AiSearchToken`. `token_id()` returns its ID.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `token_name` | Required label |
| `cf_api_id` | Required `notation.Reference` to the API token |
| `cf_api_key` | Required `notation.Credential` with the value of the API token |
| `legacy` | Sends Cloudflare's `legacy` setting. Defaults to `true` |
