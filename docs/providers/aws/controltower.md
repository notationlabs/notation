# AWS Control Tower

Control Tower applies the same rules to many AWS accounts. You enable a baseline or a control on an organizational unit (OU), which is a group of accounts in AWS Organizations. A baseline sets up the accounts, and a control forbids or reports something in them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                      | Manages                              | Status       |
| :----------------------------------------- | :----------------------------------- | :----------- |
| [`ControlTowerEnabledBaseline`](#baseline) | A baseline on an organizational unit | **Untested** |
| [`ControlTowerEnabledControl`](#control)   | A control on an organizational unit  | **Untested** |

Control Tower is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-controltower")
```

Import the classes from the path of the service, `@notation/aws/resources/controltower`.

Notation doesn't manage the landing zone, which is the setup of Control Tower itself. Set it up outside Notation first.

## Baseline

```ts [infra/organization.ts]
import { ControlTowerEnabledBaseline } from "@notation/aws/resources/controltower";

const workloads =
  "arn:aws:organizations::123456789012:ou/o-exampleorgid/ou-examplerootid111-exampleouid111";

export const baseline = new ControlTowerEnabledBaseline("tower:baseline", {
  config: {
    BaselineIdentifier:
      "arn:aws:controltower:eu-west-1::baseline/17BSJV3IGJ2QSGA2",
    BaselineVersion: "5.0",
    TargetIdentifier: workloads,
    Parameters: [
      {
        key: "IdentityCenterEnabledBaselineArn",
        value:
          "arn:aws:controltower:eu-west-1:123456789012:enabledbaseline/XAHCR50ZJEYNP9QP2",
      },
    ],
  },
});
```

Choose a version that fits the version of your landing zone. `AWSControlTowerBaseline` needs the parameter `IdentityCenterEnabledBaselineArn` if Control Tower manages IAM Identity Center. Otherwise, leave it out.

`BaselineIdentifier` and `TargetIdentifier` can't change. Deploy can change `BaselineVersion` and `Parameters`, but refuses to remove `Parameters`. **AWS can't undo an update to another version.**

**Destroying the baseline removes what it deployed to the accounts of the OU.** AWS can refuse this while the OU contains other OUs that Control Tower governs.

## Control

This control lets accounts use only the regions in its parameters:

```ts [infra/organization.ts]
import { ControlTowerEnabledControl } from "@notation/aws/resources/controltower";

export const regions = new ControlTowerEnabledControl("tower:regions", {
  config: {
    ControlIdentifier:
      "arn:aws:controlcatalog:::control/<ID of the region deny control>",
    TargetIdentifier: workloads,
    Parameters: [{ key: "AllowedRegions", value: ["eu-west-1"] }],
  },
});
```

`Parameters` is required. Use `[]` for a control without parameters. Each `value` can be any JSON value, and the control decides which ones it takes.

Deploy can change `Parameters`, but not the control or its target. AWS refuses an update while it reports that the control has drifted. Reset the control in AWS first.

**After a destroy, the accounts of the OU are no longer protected by the control.**

## What the resources have in common

- **Changes take time.** Deploy waits until Control Tower has finished. If Control Tower reports a failure, later deploys fail too until you solve it in AWS.
- **A baseline or control can be enabled only once on an OU.** Deploy fails if it already is.
- **`Tags` is an object**, such as `{ team: "platform" }`. Deploy removes a tag that isn't in your code.

## Permissions

| Resource | Permissions of `controltower`                                                      |
| :------- | :--------------------------------------------------------------------------------- |
| Baseline | `EnableBaseline`, `GetEnabledBaseline`, `UpdateEnabledBaseline`, `DisableBaseline` |
| Control  | `EnableControl`, `GetEnabledControl`, `UpdateEnabledControl`, `DisableControl`     |

Both also need `TagResource`, `UntagResource` and `ListTagsForResource`. For some requests, AWS also asks for `ManageOrganizationalUnit`, `DeregisterOrganizationalUnit`, `DescribeManagedOrganizationalUnit` and `DescribeManagedAccount` for a baseline, and `EnableGuardrail`, `DisableGuardrail` and `DescribeGuardrailForTarget` for a control.
