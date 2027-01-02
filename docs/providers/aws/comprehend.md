# Amazon Comprehend

Amazon Comprehend finds topics, names and other meaning in text. An endpoint runs your own trained model, so that an app can classify text in real time.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                             | Manages                               | Status       |
| :-------------------------------- | :------------------------------------ | :----------- |
| [`ComprehendEndpoint`](#endpoint) | The capacity that runs a custom model | **Untested** |

Comprehend is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-comprehend")
```

Import the class from the path of the service, `@notation/aws/resources/comprehend`.

Notation has no resource for custom models, flywheels or datasets. Create them outside Notation and pass their ARNs.

## Endpoint

```ts [infra/support.ts]
import { ComprehendEndpoint } from "@notation/aws/resources/comprehend";

export const tickets = new ComprehendEndpoint("tickets", {
  config: {
    EndpointName: "ticket-topics",
    ModelArn:
      "arn:aws:comprehend:eu-west-1:111122223333:document-classifier/tickets/version/v1",
    DesiredInferenceUnits: 1,
  },
});
```

**AWS charges for an endpoint until you destroy it**, also while nothing uses it. The price depends on `DesiredInferenceUnits`.

| Parameter               | Description                                                                                       |
| :---------------------- | :------------------------------------------------------------------------------------------------ |
| `EndpointName`          | Required and fixed. Deploy fails if the name is already in use                                    |
| `DesiredInferenceUnits` | Required. Deploy changes it in place                                                              |
| `ModelArn`              | A trained model. Fixed                                                                            |
| `FlywheelArn`           | A flywheel, whose active model the endpoint uses. Deploy can set another one, but can't remove it |
| `DataAccessRoleArn`     | A role that can read a model that is encrypted with your KMS key. Fixed                           |
| `Tags`                  | An object, such as `{ team: "support" }`. Deploy changes the tags in place                        |

Set either `ModelArn` or `FlywheelArn`. To use another model, declare an endpoint with a new ID and name, move your app to it, then remove the old one. Deploy can't see whether someone changed the model or the role outside your code.

Deploy waits until the endpoint is in service. If AWS reports that it failed, later deploys fail too, until you remove the endpoint from your code.

## Permissions

Deploy needs `CreateEndpoint`, `DescribeEndpoint`, `UpdateEndpoint`, `DeleteEndpoint`, `ListTagsForResource`, `TagResource` and `UntagResource` of `comprehend`. With `DataAccessRoleArn`, it also needs `iam:PassRole` for the role.
