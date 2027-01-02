# AWS Audit Manager

Audit Manager collects evidence from your AWS accounts, so that you can show an auditor that you follow a standard. A control describes one requirement and where its evidence comes from. A framework groups controls, and an assessment collects the evidence for a framework.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                   | Manages                                       | Status       |
| :-------------------------------------- | :-------------------------------------------- | :----------- |
| [`AuditManagerControl`](#control)       | A requirement and the sources of its evidence | **Untested** |
| [`AuditManagerAssessment`](#assessment) | The collection of evidence for a framework    | **Untested** |

Audit Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-auditmanager")
```

Import the classes from the path of the service, `@notation/aws/resources/auditmanager`.

Notation doesn't manage frameworks. Use a standard framework, or create one outside Notation and add your controls to it.

`Tags` is an object, such as `{ team: "security" }`. Deploy removes a tag that isn't in your code.

## Control

This control collects the result of an AWS Config rule as evidence:

```ts [infra/audit.ts]
import { AuditManagerControl } from "@notation/aws/resources/auditmanager";

export const encryption = new AuditManagerControl("audit:encryption", {
  config: {
    ControlName: "Volumes are encrypted",
    Description: "Every EBS volume uses encryption",
    ControlMappingSources: [
      {
        sourceName: "encrypted-volumes",
        sourceSetUpOption: "System_Controls_Mapping",
        sourceType: "AWS_Config",
        sourceKeyword: {
          keywordInputType: "SELECT_FROM_LIST",
          keywordValue: "ENCRYPTED_VOLUMES",
        },
      },
    ],
  },
});
```

Set `sourceSetUpOption`. If you leave it out, Audit Manager chooses it, and each deploy then finds a difference and updates the control.

Deploy changes the control in place. It refuses to remove `Description`, `TestingInformation`, `ActionPlanTitle` or `ActionPlanInstructions` once you have set it, because AWS doesn't document how. The config can't contain a `sourceId`, because only an update accepts it.

## Assessment

```ts [infra/audit.ts]
import { AuditManagerAssessment } from "@notation/aws/resources/auditmanager";

export const yearly = new AuditManagerAssessment("audit:yearly", {
  config: {
    AssessmentName: "Yearly review",
    FrameworkId: "a1b2c3d4-5678-90ab-cdef-111111111111",
    AssessmentReportsDestination: {
      destinationType: "S3",
      destination: "s3://shop-audit-reports",
    },
    Scope: { awsAccounts: [{ id: "123456789012" }] },
    Roles: [
      {
        roleType: "PROCESS_OWNER",
        roleArn: "arn:aws:iam::123456789012:role/audit-owner",
      },
    ],
  },
});
```

`FrameworkId` can't change. Deploy changes the other settings in place, but refuses to remove `Description`.

Notation doesn't manage the status of the assessment. AWS refuses to update an assessment that someone has set to inactive.

**Destroying an assessment deletes the evidence that it collected.** To keep the evidence, set the assessment to inactive in AWS instead.

## Permissions

| Resource   | Permissions of `auditmanager`                                               |
| :--------- | :-------------------------------------------------------------------------- |
| Control    | `CreateControl`, `GetControl`, `UpdateControl`, `DeleteControl`             |
| Assessment | `CreateAssessment`, `GetAssessment`, `UpdateAssessment`, `DeleteAssessment` |

Both also need `TagResource` and `UntagResource`.
