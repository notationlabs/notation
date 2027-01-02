# Amazon WorkSpaces

WorkSpaces provides virtual desktops, which AWS calls WorkSpaces. A directory has the users and the settings of their desktops. An image holds the software of a desktop, and a bundle combines an image with hardware. AI agents can also work on a desktop, with the models, instructions and policies that you give them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                             | Manages                                           | Status       |
| :---------------------------------------------------------------- | :------------------------------------------------ | :----------- |
| [`WorkSpacesWorkspaceDirectory`](#directory)                      | The registration and settings of a directory      | **Untested** |
| [`WorkSpacesIpGroup`](#ip-access-control-group)                   | The addresses from which users can connect        | **Untested** |
| [`WorkSpacesWorkspace`](#workspace)                               | The desktop of one user                           | **Untested** |
| [`WorkSpacesAccountLink`](#account-link)                          | An invitation that links another account to yours | **Untested** |
| [`WorkSpacesWorkspaceImage`](#image)                              | An image made from a desktop                      | **Untested** |
| [`WorkSpacesWorkspaceBundle`](#bundle)                            | The image and hardware of new desktops            | **Untested** |
| [`WorkSpacesConnectClientAddIn`](#connect-client-add-in)          | The Amazon Connect add-in of a directory          | **Untested** |
| [`WorkSpacesAgenticContext`](#agentic-context)                    | Instructions for agents                           | **Untested** |
| [`WorkSpacesAgentEnforcedPolicy`](#policies)                      | A policy that the agent enforces                  | **Untested** |
| [`WorkSpacesWorkspaceEnforcedPolicy`](#policies)                  | A policy that the desktop enforces                | **Untested** |
| [`WorkSpacesAgenticPersonaConfiguration`](#persona-configuration) | The setup of new desktops for agents              | **Untested** |

WorkSpaces is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-workspaces")
```

## IP access control group

`WorkSpacesIpGroup` is **Untested**, and deploy never replaces it. It lists the addresses from which users can connect:

```ts [infra/desktops.ts]
import { WorkSpacesIpGroup } from "@notation/aws/resources/workspaces";

export const offices = new WorkSpacesIpGroup("desktops:offices", {
  config: {
    GroupName: "offices",
    GroupDesc: "The networks of our offices",
    UserRules: [{ ipRule: "203.0.113.0/24", ruleDesc: "Leeds" }],
  },
});
```

The group does nothing until a [directory](#directory) uses it. Only `UserRules` and `Tags` can change, and a change of the rules applies to each directory with the group. A group can have 30 rules.

AWS refuses to delete a group that a directory uses. Remove it from `GroupIds` of each directory first.

## Directory

`WorkSpacesWorkspaceDirectory` is **Untested**, and deploy never replaces it. It registers an existing directory of AWS Directory Service with WorkSpaces, and sets what its users can do:

```ts [infra/desktops.ts]
import { WorkSpacesWorkspaceDirectory } from "@notation/aws/resources/workspaces";

export const staff = new WorkSpacesWorkspaceDirectory("desktops:staff", {
  config: {
    DirectoryServiceId: "d-0123456789",
    SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    WorkspaceCreationProperties: { UserEnabledAsLocalAdministrator: false },
    WorkspaceAccessProperties: { DeviceTypeWeb: "DENY" },
    SelfservicePermissions: {
      RestartWorkspace: "ENABLED",
      RebuildWorkspace: "DISABLED",
    },
    GroupIds: [offices.outputRef("GroupId")],
  },
});
```

The first directory of an account needs the IAM role `workspaces_DefaultRole`. Without `DirectoryServiceId`, WorkSpaces makes a directory of its own, for example for pools. It then needs a `WorkspaceDirectoryName`, by which deploy can find it after an interrupted create.

| Parameters                                                                                                                                                                                                                                                  | Description                                                                                                      |
| :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| `DirectoryServiceId`, `WorkspaceDirectoryName`, `WorkspaceDirectoryDescription`, `WorkspaceType`, `SubnetIds`, `Tenancy`, `EnableSelfService`, `UserIdentityType`, `WorkspaceOsUserMode`, `IdcInstanceArn`, `MicrosoftEntraConfig`, `ActiveDirectoryConfig` | Used only for the registration. They can't change, and deploy can't see a change that was made outside your code |
| `WorkspaceCreationProperties`                                                                                                                                                                                                                               | The defaults of new desktops                                                                                     |
| `WorkspaceAccessProperties`                                                                                                                                                                                                                                 | The devices and VPC endpoints from which users can connect                                                       |
| `SelfservicePermissions`                                                                                                                                                                                                                                    | What users can change in their desktop                                                                           |
| `SamlProperties`, `CertificateBasedAuthProperties`                                                                                                                                                                                                          | How users sign in. Turn one off with `Status: "DISABLED"`                                                        |
| `EndpointEncryptionMode`, `StreamingProperties`, `ClientProperties`                                                                                                                                                                                         | How desktops are streamed, and the settings of the client                                                        |
| `IamProperties`                                                                                                                                                                                                                                             | `WorkspaceIamRoleArn`, the role of desktops that have none of their own                                          |
| `GroupIds`                                                                                                                                                                                                                                                  | The [IP access control groups](#ip-access-control-group), up to 35                                               |
| `Tags`                                                                                                                                                                                                                                                      | The tags as an object                                                                                            |

**Without an IP access control group, users can connect from every address.** Deploy therefore refuses to remove `GroupIds` from your code once it is set. If you want to allow every address, set `GroupIds: []`. When you change the list, deploy adds the new groups before it removes the old ones.

- What an update does to a setting that it leaves out is: Not known. Deploy sends back the live value of each member that your code doesn't have. It refuses to remove a setting or a member, except for `IamProperties`, `UserAccessUrl`, `RelayStateParameterName`, `CertificateAuthorityArn` and `Tags`.
- Deploy only watches the settings that your code has.
- `MicrosoftEntraConfig` and `ActiveDirectoryConfig` take the ARN of a secret in Secrets Manager. The secret itself never gets into the state.
- The registration code that users type into their client isn't an output, because state would store it as plain text. Look it up in the WorkSpaces console.
- Deploy refuses a directory that is registered already.
- If the registration fails, deploy shows the reason and keeps the directory in its state. Destroy it, and deploy again.

**Destroy removes the registration and the settings.** The directory in AWS Directory Service and its users stay. AWS refuses this while the directory has desktops. AWS can charge for a directory without desktops, so delete it in AWS Directory Service if you don't need it.

## WorkSpace

`WorkSpacesWorkspace` is **Untested**, and deploy never replaces it. It is the desktop of one user:

```ts [infra/desktops.ts]
import { WorkSpacesWorkspace } from "@notation/aws/resources/workspaces";

export const sam = new WorkSpacesWorkspace("desktops:sam", {
  config: {
    DirectoryId: staff.outputRef("DirectoryId"),
    UserName: "sam",
    BundleId: standard.outputRef("BundleId"), // ← from "Bundle" below
    WorkspaceProperties: {
      RunningMode: "AUTO_STOP",
      RunningModeAutoStopTimeoutInMinutes: 60,
      ComputeTypeName: "STANDARD",
      UserVolumeSizeGib: 100,
    },
  },
});
```

**Destroy deletes the files of the user, and AWS can't restore them.** Back them up first. Destroy, and a deploy without the resource, ask for your approval. AWS refuses to delete a suspended desktop.

**A change that needs a new desktop would also delete the files**, so deploy refuses it. Only `WorkspaceProperties`, `IamProperties` and `Tags` can change. The directory, user, bundle, encryption, IPv6 address and operating system can't. Deploy can't see it if one of them differs from your code.

- Deploy changes the compute type and the size of each volume one after the other, and waits for each. AWS allows the first such change six hours after the launch, and restricts how often you can make one. A change of a volume needs a reboot afterwards.
- A volume can only grow. If a user makes their volume larger than in your code, deploy asks you to set the new size. To prevent this, set `IncreaseVolumeSize: "DISABLED"` in `SelfservicePermissions` of the directory. In the same way, deploy changes back a compute type or running mode that a user chose, if your code has one.
- What an update does to a property that it leaves out is: Not known. Deploy therefore refuses to remove a property.
- Deploy refuses a second desktop for the user in the same directory, because an interrupted deploy can have made the first one. AWS doesn't say whether a user can have several.
- A desktop that belongs to nobody has the `UserName` `"[UNDEFINED]"` and a `WorkspaceName`. AWS only allows this, and the running mode `MANUAL`, for some accounts.
- Notation can't start, stop, reboot, rebuild, restore or migrate a desktop, set its maintenance state, or create a standby desktop in another region.

AWS bills a desktop while it exists. With `ALWAYS_ON`, it bills the whole month.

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

## Image

This makes an image of an existing desktop:

```ts [infra/desktops.ts]
import { WorkSpacesWorkspaceImage } from "@notation/aws/resources/workspaces";

const office = new WorkSpacesWorkspaceImage("desktops:office-image", {
  config: {
    Name: "office",
    Description: "Windows with the office tools",
    WorkspaceId: "ws-0123456789",
  },
});
```

The desktop must be running and not encrypted. Notation can't copy or import an image. Only `Tags` can change, and a later change of the desktop doesn't change the image.

**Destroy deletes the image.** AWS refuses this while a bundle uses the image or another account shares it.

## Bundle

```ts [infra/desktops.ts]
import { WorkSpacesWorkspaceBundle } from "@notation/aws/resources/workspaces";

export const standard = new WorkSpacesWorkspaceBundle("desktops:standard", {
  config: {
    Name: "office-standard",
    Description: "Standard office desktop",
    ImageId: office.outputRef("ImageId"),
    ComputeType: { Name: "STANDARD" },
    UserStorage: { Capacity: "50" },
    RootStorage: { Capacity: "80" },
  },
});
```

Only `ImageId` and `Tags` can change. Existing desktops keep their old image until you rebuild them. AWS refuses to delete a bundle that a desktop uses. After a delete, wait at least two hours before you use its name again.

## Connect client add-in

This shows the workspace of an Amazon Connect contact center in the WorkSpaces client:

```ts [infra/desktops.ts]
import { WorkSpacesConnectClientAddIn } from "@notation/aws/resources/workspaces";

export const contactCenter = new WorkSpacesConnectClientAddIn(
  "desktops:contact-center",
  {
    config: {
      ResourceId: "d-0123456789",
      Name: "contact-center",
      URL: "https://shop.my.connect.aws/ccp-v2/",
    },
  },
);
```

`ResourceId` is the ID of a WorkSpaces directory and can't change. A directory can have only one add-in. Don't put a secret into the URL, because state stores it as plain text.

## Agentic context

A context is a Markdown file that AWS writes to a desktop for its agents:

```ts [infra/agents.ts]
import { WorkSpacesAgenticContext } from "@notation/aws/resources/workspaces";

const review = new WorkSpacesAgenticContext("agents:review", {
  config: {
    Name: "code-review",
    ContextType: "SKILL",
    TargetFilePath: "code-review.md",
    ContextBody: "# Code review\n\nCheck the tests first.",
  },
});
```

`ContextType` is `"STEERING"`, `"SKILL"` or `"WORKFLOW"`. State stores `ContextBody` as plain text, so don't put a secret into it.

## Policies

Both kinds of policy take a policy document as JSON text. This example reads one from a file:

```ts [infra/agents.ts]
import { readFileSync } from "node:fs";
import {
  WorkSpacesAgentEnforcedPolicy,
  WorkSpacesWorkspaceEnforcedPolicy,
} from "@notation/aws/resources/workspaces";

const agentPolicy = new WorkSpacesAgentEnforcedPolicy("agents:agent-policy", {
  config: {
    Name: "agent-limits",
    PolicyBody: readFileSync("policies/agent.json", "utf8"),
  },
});

const desktopPolicy = new WorkSpacesWorkspaceEnforcedPolicy(
  "agents:desktop-policy",
  {
    config: {
      Name: "desktop-limits",
      PolicyBody: readFileSync("policies/desktop.json", "utf8"),
    },
  },
);
```

AWS refuses to delete a policy that a desktop or a persona configuration uses.

## Persona configuration

```ts [infra/agents.ts]
import { WorkSpacesAgenticPersonaConfiguration } from "@notation/aws/resources/workspaces";

export const reviewer = new WorkSpacesAgenticPersonaConfiguration(
  "agents:reviewer",
  {
    config: {
      Name: "reviewer",
      ModelIds: ["example-model-id"],
      AgenticContextIds: [review.outputRef("Id")],
      AgentEnforcedPolicyId: agentPolicy.outputRef("PolicyId"),
      WorkspaceEnforcedPolicyId: desktopPolicy.outputRef("PolicyId"),
    },
  },
);
```

`ModelIds` must be in the list of models of your account. Notation doesn't manage that list or the connectors in `AgenticConnectorIds`. If you destroy the configuration, the desktops that were created with it stay.

**AWS can't change a context, a policy or a persona configuration, except for its tags.** Deploy refuses other changes. Declare a new one with another ID and name, use it, and then remove the old one. Deploy only checks that these resources still exist.

## Permissions

| Resource                  | Permissions of `workspaces`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IP access control group   | `CreateIpGroup`, `DescribeIpGroups`, `UpdateRulesOfIpGroup`, `DeleteIpGroup`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Directory                 | `RegisterWorkspaceDirectory`, `DescribeWorkspaceDirectories`, `DeregisterWorkspaceDirectory`, and for each setting that you use: `ModifyWorkspaceCreationProperties`, `ModifyWorkspaceAccessProperties`, `ModifySelfservicePermissions`, `ModifySamlProperties`, `ModifyCertificateBasedAuthProperties`, `ModifyEndpointEncryptionMode`, `ModifyStreamingProperties`, `ModifyClientProperties` with `DescribeClientProperties`, `ModifyWorkspaceIamProperties`, `AssociateIpGroups` and `DisassociateIpGroups` |
| WorkSpace                 | `CreateWorkspaces`, `DescribeWorkspaces`, `ModifyWorkspaceProperties`, `ModifyWorkspaceIamProperties`, `TerminateWorkspaces`                                                                                                                                                                                                                                                                                                                                                                                   |
| Account link              | `CreateAccountLinkInvitation`, `GetAccountLink`, `DeleteAccountLinkInvitation`                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Image                     | `CreateWorkspaceImage`, `DescribeWorkspaceImages`, `DeleteWorkspaceImage`                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Bundle                    | `CreateWorkspaceBundle`, `DescribeWorkspaceBundles`, `UpdateWorkspaceBundle`, `DeleteWorkspaceBundle`                                                                                                                                                                                                                                                                                                                                                                                                          |
| Connect client add-in     | `CreateConnectClientAddIn`, `DescribeConnectClientAddIns`, `UpdateConnectClientAddIn`, `DeleteConnectClientAddIn`                                                                                                                                                                                                                                                                                                                                                                                              |
| Agentic context           | `CreateAgenticContext`, `GetAgenticContext`, `DeleteAgenticContext`                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Agent-enforced policy     | `CreateAgentEnforcedPolicy`, `BatchGetAgentEnforcedPolicy`, `DeleteAgentEnforcedPolicy`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| WorkSpace-enforced policy | `CreateWorkspaceEnforcedPolicy`, `BatchGetWorkspaceEnforcedPolicy`, `DeleteWorkspaceEnforcedPolicy`                                                                                                                                                                                                                                                                                                                                                                                                            |
| Persona configuration     | `CreateAgenticPersonaConfiguration`, `BatchGetAgenticPersonaConfiguration`, `DeleteAgenticPersonaConfiguration`                                                                                                                                                                                                                                                                                                                                                                                                |

All of them except the account link and the add-in also need `DescribeTags`, `CreateTags` and `DeleteTags`.
