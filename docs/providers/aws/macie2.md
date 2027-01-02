# Amazon Macie

Amazon Macie finds sensitive data in S3. An administrator account can manage Macie for other accounts, which are its members.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                     | Manages                                          | Status       |
| :------------------------ | :----------------------------------------------- | :----------- |
| [`Macie2Member`](#member) | An account that your Macie administrator manages | **Untested** |

Macie is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-macie2")
```

Import the class from the path of the service, `@notation/aws/resources/macie2`.

## Member

Deploy this with the administrator account:

```ts [infra/security.ts]
import { Macie2Member } from "@notation/aws/resources/macie2";

export const payments = new Macie2Member("macie:payments", {
  config: {
    AccountId: "123456789012",
    Email: "payments@example.com",
  },
});
```

- For an account in your AWS organization, **this turns on Macie in that account**, which AWS charges for.
- Any other account needs an invitation. Deploy doesn't send it, so invite the account in Macie. The account must then accept.

Only `Tags` can change. Deploy refuses a change of `AccountId` or `Email`, and refuses a member that already exists. It can't see whether the email address differs from your code, and it doesn't suspend or resume Macie.

**Macie refuses to delete an active member.** Disassociate the account in Macie before you destroy the resource. Macie then stays on in that account.

## Permissions

Deploy needs `CreateMember`, `GetMember`, `DeleteMember`, `TagResource` and `UntagResource` of `macie2`.
