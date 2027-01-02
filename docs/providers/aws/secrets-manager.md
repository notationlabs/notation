# AWS Secrets Manager

Secrets Manager stores passwords, tokens and other secrets that your apps read while they run.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production secrets first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update and destroy them.

`SecretsManagerSecret` was tested on AWS with changes of its description and tags.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SecretsManagerSecret`](#secret) | A secret without its value | Tested |
| [`SecretsManagerResourcePolicy`](#resource-policy) | Who else can use a secret | **Untested** |

Secrets Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-secrets-manager")
```

## Secret

This creates an empty secret for the key of a payment provider:

```ts [infra/secrets.ts]
import { SecretsManagerSecret } from "@notation/aws/resources/secrets-manager";

export const paymentKey = new SecretsManagerSecret("payment-key", {
  config: {
    Name: "shop/prod/payment-key",
    Description: "API key of the payment provider",
    Tags: { team: "shop" },
  },
});
```

**Notation doesn't set the value of the secret.** Set it with another tool, such as `aws secretsmanager put-secret-value`. Deploy never reads or changes the value. To set a secret value from Notation, use a [`SecureString` parameter](./ssm.md#store-a-secret).

To read the secret, an app needs the permission `secretsmanager:GetSecretValue` on `paymentKey.outputRef("ARN")`.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. Letters, digits and `/_+=.@-`. Can't change |
| `Description` | Up to 2,048 characters |
| `KmsKeyId` | The KMS key that encrypts the secret. Defaults to the key `aws/secretsmanager` |
| `Type` | The partner that holds an external secret. Deploy can change it, but not remove it |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |
| `AddReplicaRegions` | Copies of the secret in other Regions, each with a `Region` and optionally a `KmsKeyId`. Can't change |
| `CrossAccountPrimary` | The `PrimarySecretARN` of a secret in another account that this one copies. Can't change |

**Write nothing secret in these parameters.** The state stores all of them as plain text.

Deploy fails if the name is taken. It never takes over a secret that it didn't create.

**Without `KmsKeyId`, an update sets the key back to `aws/secretsmanager`.** If someone sets another key outside Notation, add it to your code before you change the description or the type.

### Replicas

Deploy only sets replicas when it creates the secret, and it can't see whether they still match your code. To change them later, use another tool and leave the parameter as it is.

### Delete a secret

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the secret's values. AWS then keeps the secret for 30 days. Until the end of that time, you can get it back with `aws secretsmanager restore-secret`, and you can't use its name for a new secret.

AWS refuses to delete a secret that still has replicas, so remove them first.

If someone schedules the deletion outside Notation, deploy takes the secret for deleted and tries to create it again. This fails while AWS keeps the name. Restore the secret, then deploy again.

## Resource policy

A resource policy can let another AWS account read a secret:

```ts [infra/secrets.ts]
import { SecretsManagerResourcePolicy } from "@notation/aws/resources/secrets-manager";

export const paymentKeyPolicy = new SecretsManagerResourcePolicy("payment-key:policy", {
  config: {
    SecretARN: paymentKey.outputRef("ARN"),
    ResourcePolicy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::123456789012:role/payments" },
          Action: "secretsmanager:GetSecretValue",
          Resource: "*", // <- only this secret
        },
      ],
    },
  },
});
```

The other account can only decrypt the secret if the secret uses a KMS key of your own, and the policy of that key allows it too.

A secret has one policy, so put all statements in one resource. Deploy fails if the secret already has a policy. It puts back a policy that someone changed outside Notation. **Don't let another tool write the policy during a deploy**, because Secrets Manager can't refuse the second write.

| Parameter | Description |
| :--- | :--- |
| `SecretARN` | Required. The whole ARN of the secret, with the 6 characters at its end. Can't change |
| `ResourcePolicy` | Required. The policy as an object, up to 20,480 characters. Write nothing secret in it |
| `BlockPublicPolicy` | Whether AWS refuses a policy that gives broad access. Defaults to `true` |

AWS checks `BlockPublicPolicy` only when deploy writes the policy, and never returns it.

## AWS permissions

Deploy needs these `secretsmanager` permissions: `CreateSecret`, `DescribeSecret`, `UpdateSecret`, `DeleteSecret`, `TagResource` and `UntagResource`. Replicas in other Regions also need `ReplicateSecretToRegions`, and a copy from another account needs `PutResourcePolicy`.

A resource policy needs `PutResourcePolicy`, `GetResourcePolicy` and `DeleteResourcePolicy`.

With a KMS key of your own, deploy also needs `kms:GenerateDataKey`, `kms:Encrypt` and `kms:Decrypt` on the key.
