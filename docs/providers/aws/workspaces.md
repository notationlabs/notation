# Amazon WorkSpaces

WorkSpaces provides virtual desktops. An account link connects two AWS accounts that use it.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`WorkSpacesAccountLink`](#account-link) | An invitation that links another account to yours | **Untested** |

WorkSpaces is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-workspaces")
```

## Account link

This invites the account `123456789012`:

```ts [infra/desktops.ts]
import { WorkSpacesAccountLink } from "@notation/aws/resources/workspaces";

export const partner = new WorkSpacesAccountLink("partner", {
  config: { TargetAccountId: "123456789012" },
});
```

Deploy sends the invitation and doesn't wait for an answer. The other account must accept it outside Notation.

**You can't undo an accepted link.** AWS can delete an invitation, but has no call that removes a link after the other account accepted it. Destroy might then fail.

Deploy refuses a change of `TargetAccountId`. To invite another account, declare a new link with another ID. Deploy only checks that the link still exists, and doesn't show whether the other account accepted or rejected it.

Deploy needs the permissions `CreateAccountLinkInvitation`, `GetAccountLink` and `DeleteAccountLinkInvitation` of `workspaces`.
