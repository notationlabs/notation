# Sprites Overview

`@notation/sprites` makes API tokens for [Fly.io Sprites](https://docs.fly.io/sprites/quickstart.md), which are sandboxes with their own disk and URL. Each token allows only the actions and Sprites that you choose, and deploy renews it.

Making, renewing and revoking a `ScopedToken` is tested against Sprites. That Sprites keeps to each limit of a token isn't, so try the limits that you rely on.

## Credentials

Deploy reads `SPRITES_TOKEN`. Create this token in the Fly.io dashboard, under `fly.io/dashboard/<organization>/sprites/tokens`. **Don't set an expiry or a limit**, because Sprites then refuses to make other tokens with it.

```sh [Terminal]
read -rs SPRITES_TOKEN && export SPRITES_TOKEN
```

This token has full access to the Sprites of its organization. Use it only to deploy. If you revoke it, every token that it made stops working too.

**Always deploy a stage with a token of the same organization.** Otherwise Sprites can't find the scoped tokens of the stage, and Notation takes them for revoked although they still work.

## Scoped tokens

This token can create, use and delete Sprites whose names start with `preview-`:

```ts [infra/sprites.ts]
import { tokens } from "@notation/sprites/resources";

export const previewToken = new tokens.ScopedToken("sprites:previews", {
  config: {
    Description: "Preview environments",
    Ttl: 31_536_000,
    NamePrefix: "preview-",
    Sprites: { "*": ["read", "create", "start", "proxy", "destroy"] },
  },
});
```

Pass `previewToken.credentials.Value` to the resource that needs the token, such as a Worker secret. Notation never writes the value to its state.

| Parameter     | Description                                                                                                                                                                                                                                             |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Ttl`         | Required. The token's lifetime in seconds, at most 31,536,000, which is a year                                                                                                                                                                          |
| `Sprites`     | Required. The [actions](https://docs.fly.io/sprites/sprites-2/scoped-tokens.md) that the token allows, by the name of a Sprite, or by `*` for all. A Sprite that you name must exist already. If you delete it and make it again, replace the token too |
| `NamePrefix`  | What the name of a Sprite must start with                                                                                                                                                                                                               |
| `MaxSprites`  | How many Sprites the token may create. Failed creates and deleted Sprites count too. The count starts again when deploy renews the token                                                                                                                |
| `Labels`      | The labels that a Sprite must have. A token with labels can't create Sprites                                                                                                                                                                            |
| `Services`    | The service URLs that the token may reach, with their ports. `[]` allows every port                                                                                                                                                                     |
| `Description` | A note for yourself                                                                                                                                                                                                                                     |

Any change replaces the token. Deploy makes the new token, updates the resources that use it, and then revokes the old one.

## Renewal

Deploy replaces a token in the last third of its lifetime. With a `Ttl` of a year, the first deploy in the last four months renews it. **Without a deploy in that time, the token expires**, and Sprites answers with `401`. A deploy with `--no-drift-detection` doesn't renew tokens.

The old token stops working as soon as the deploy has updated your resources. A program that still holds the old value, such as a job that is running, then gets a `401`.

Notation also replaces the token if you only change the order of a list, such as the actions.

## Get a new token

**Change the token's `Description`, and deploy.** Notation makes the new token before it revokes the old one. Do this if:

- you revoked the token by hand, which Notation can't see
- you add a resource that needs the value, because Sprites shows it only once
- a deploy says that a resource has not received the value, such as after a deploy that failed halfway

That error also suggests `--replace` and `--credential`. **Don't use them here.** Notation refuses `--replace`, because it would revoke the working token first. Don't add `--override-loss-protection` either. With `--credential`, Notation would renew your own token on the wrong date.

If the connection fails while Sprites makes a token, the deploy fails, and the next one makes another. The first token might exist, but nobody has its value. It expires after its `Ttl`.

## Change `SPRITES_TOKEN`

1. Set `SPRITES_TOKEN` to the new token.
2. Change the `Description` of every `ScopedToken`, and deploy.
3. Revoke the old `SPRITES_TOKEN` in the dashboard. This also revokes every token that it made.
