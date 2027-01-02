# AWS Secrets Manager

Secrets Manager stores passwords, tokens and other secrets that your apps read while they run.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production secrets first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update and destroy them.

`SecretsManagerSecret` was tested on AWS with changes of its description and tags.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SecretsManagerSecret`](#secret) | A secret without its value | Tested |
| [`SecretsManagerSecretVersion`](#secret-value) | The value of a secret | **Untested** |
| [`SecretsManagerRotation`](#rotation) | When a Lambda function changes the value | **Untested** |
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

**The new secret has no value.** Set it with a [`SecretsManagerSecretVersion`](#secret-value), or with another tool, such as `aws secretsmanager put-secret-value`.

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

## Secret value

This stores a key from an environment variable in the secret:

```ts [infra/secrets.ts]
import { SecretsManagerSecretVersion } from "@notation/aws/resources/secrets-manager";
import { sources } from "@notation/std/resources";

const source = new sources.Env("payment-key:source", {
  config: { key: "PAYMENT_KEY", version: "1" }, // <- raise it with each new key
});

export const paymentKeyValue = new SecretsManagerSecretVersion("payment-key:value", {
  config: {
    SecretARN: paymentKey.outputRef("ARN"),
    SecretString: source.credentials.value,
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `SecretARN` | Required and fixed. The whole ARN of the secret, with the 6 characters at its end |
| `SecretString` | Required. A [credential](../../core/secrets.md) with up to 65,536 characters. Deploy refuses plain text, because the state would contain it |

The output `VersionId` is the ID of the current version. Deploy never reads the value, and it isn't in the state, in plans or in logs.

**A new credential stores a new version, and apps get it with their next read.** AWS keeps the version before it with the label `AWSPREVIOUS`. Don't store a new value more than once in 10 minutes for long, because a secret can have only 100 versions.

Deploy doesn't replace a value that it didn't write:

- The create fails if the secret already has a value.
- **If a rotation or another tool changes the value, deploy leaves the new one in place and doesn't report it.** If you then change the credential in your code, deploy fails. Remove the resource from your code to keep the new value.
- An update fails while a rotation is running, or after one that failed.

Don't let another tool store a value during a deploy, because Secrets Manager can't refuse the second write.

If a deploy is interrupted while it stores the first value, deploy again with the same value.

**Destroy leaves the value in the secret.** AWS can only delete the current value together with the secret. If you remove this resource from your code and add it again later, deploy can refuse the value that it finds.

The resource doesn't support `SecretBinary` or labels of your own.

## Rotation

A rotation calls a Lambda function on a schedule. The function changes the password, for example in a database, and stores it in the secret. AWS documents [how to write the function](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotating-secrets.html).

```ts [infra/secrets.ts]
import { lambda } from "@notation/aws/lambda";
import { lambda as resources } from "@notation/aws/resources";
import { SecretsManagerRotation } from "@notation/aws/resources/secrets-manager";

const rotate = lambda({ id: "rotate-key", code: { type: "file", path: "dist/rotate.js" } });

const allowRotation = new resources.LambdaPermission("rotate-key:secrets-manager", {
  config: {
    Action: "lambda:InvokeFunction",
    Principal: "secretsmanager.amazonaws.com",
    SourceArn: paymentKey.outputRef("ARN"),
  },
  dependencies: { lambda: rotate.fn },
});

export const rotation = new SecretsManagerRotation("payment-key:rotation", {
  config: {
    SecretARN: paymentKey.outputRef("ARN"),
    RotationLambdaARN: rotate.fn.outputRef("FunctionArn"),
    RotationRules: { ScheduleExpression: "rate(30 days)", Duration: "3h" },
  },
});
rotation.dependOn(allowRotation);
rotation.dependOn(paymentKeyValue); // <- the secret's first value
```

The secret needs a value before its first rotation. If you store it with a [`SecretsManagerSecretVersion`](#secret-value), let the rotation depend on it, as here. Otherwise, the test of the function can run first and make the create of the value fail. The function's role needs permission to read and write the secret.

| Parameter | Description |
| :--- | :--- |
| `SecretARN` | Required and fixed. The whole ARN of the secret |
| `RotationLambdaARN` | Required. The ARN of the function |
| `RotationRules` | Required. Either `AutomaticallyAfterDays`, from 1 to 1,000, or a `ScheduleExpression` in UTC, such as `"rate(30 days)"` or `"cron(0 3 1 * ? *)"`. The shortest interval is 4 hours. `Duration` is the length of the window in hours, such as `"3h"` |

- **Deploy doesn't rotate the secret at once.** It sets the schedule, and AWS only calls the function to test it. To rotate now, run `aws secretsmanager rotate-secret`. After a change of the schedule, AWS can still make a rotation that the old one had planned.
- Deploy fails if the secret already has a rotation. It puts back a schedule or a function that someone changed, and turns a canceled rotation on again. **Don't let another tool set up a rotation during a deploy.**
- **Deploy and destroy refuse to change or cancel a rotation while one is running**, or after one that failed. The database could already have a password that only the version with the label `AWSPENDING` contains. Wait, or finish the rotation yourself and remove the label.
- After destroy, the secret keeps its value, and nothing changes it anymore.
- Once `Duration` is set, deploy can change it but not remove it. Without it, deploy can't see a duration that someone else set. Deploy keeps that duration while the schedule in your code stays the same. With a new schedule, AWS might reset it.
- If a deploy is interrupted during the create, the next one refuses the rotation that it finds. Cancel it if it is yours, then deploy again.

The resource only supports rotation by a Lambda function. It doesn't support secrets that a partner rotates, or that an AWS service such as RDS manages.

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

A secret value needs `PutSecretValue` and `DescribeSecret`. A rotation needs `RotateSecret`, `CancelRotateSecret` and `DescribeSecret`, and `lambda:InvokeFunction` on the function.

A resource policy needs `PutResourcePolicy`, `GetResourcePolicy` and `DeleteResourcePolicy`.

With a KMS key of your own, deploy also needs `kms:GenerateDataKey`, `kms:Encrypt` and `kms:Decrypt` on the key.
