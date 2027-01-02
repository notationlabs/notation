# Amazon Macie

Amazon Macie finds sensitive data in S3. An administrator account can manage Macie for other accounts, which are its members. Allow lists and findings filters decide what Macie reports.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                      | Manages                                          | Status       |
| :----------------------------------------- | :----------------------------------------------- | :----------- |
| [`Macie2Member`](#member)                  | An account that your Macie administrator manages | **Untested** |
| [`Macie2AllowList`](#allow-list)           | Text that Macie ignores                          | **Untested** |
| [`Macie2FindingsFilter`](#findings-filter) | Criteria that hide or select findings            | **Untested** |

Macie is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-macie2")
```

Import the classes from the path of the service, `@notation/aws/resources/macie2`.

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

## Allow list

An allow list names text that isn't sensitive, such as the phone number of your shop:

```ts [infra/security.ts]
import { Macie2AllowList } from "@notation/aws/resources/macie2";

export const known = new Macie2AllowList("macie:known", {
  config: {
    AllowListName: "shop-known",
    Criteria: { regex: "\\+15555550123" },
  },
});
```

Set either `regex`, or `s3WordsList` with the `bucketName` and `objectKey` of a text file. **Macie refuses a change from one to the other**, so declare a new list for that. A change of anything else works, but deploy refuses to remove `Description`.

Deploy doesn't check whether Macie can read the file. Look at the status of the list in Macie. A destroy fails while an unfinished job uses the list, because deploy doesn't force the deletion.

## Findings filter

This archives all findings of one bucket:

```ts [infra/security.ts]
import { Macie2FindingsFilter } from "@notation/aws/resources/macie2";

export const samples = new Macie2FindingsFilter("macie:samples", {
  config: {
    FindingsFilterName: "shop-samples",
    Action: "ARCHIVE",
    FindingCriteria: {
      criterion: {
        "resourcesAffected.s3Bucket.name": { eq: ["shop-samples"] },
      },
    },
  },
});
```

**`"ARCHIVE"` hides matching findings.** `"NOOP"` only saves the criteria. `Position` sets the order of the filters. All parameters can change, but deploy refuses to remove `Description` or `Position`.

If a deploy stops while it creates a list or a filter, look for it in Macie before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `macie2`, and `TagResource` and `UntagResource` for the tags:

| Resource        | Permissions                                                                                 |
| :-------------- | :------------------------------------------------------------------------------------------ |
| Member          | `CreateMember`, `GetMember`, `DeleteMember`                                                 |
| Allow list      | `CreateAllowList`, `GetAllowList`, `UpdateAllowList`, `DeleteAllowList`                     |
| Findings filter | `CreateFindingsFilter`, `GetFindingsFilter`, `UpdateFindingsFilter`, `DeleteFindingsFilter` |
