# Amazon WorkSpaces

WorkSpaces provides virtual desktops, which AWS calls WorkSpaces. An image holds the software of a desktop, and a bundle combines an image with hardware. AI agents can also work on a desktop, with the models, instructions and policies that you give them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                             | Manages                                           | Status       |
| :---------------------------------------------------------------- | :------------------------------------------------ | :----------- |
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

| Resource                  | Permissions of `workspaces`                                                                                       |
| :------------------------ | :---------------------------------------------------------------------------------------------------------------- |
| Account link              | `CreateAccountLinkInvitation`, `GetAccountLink`, `DeleteAccountLinkInvitation`                                    |
| Image                     | `CreateWorkspaceImage`, `DescribeWorkspaceImages`, `DeleteWorkspaceImage`                                         |
| Bundle                    | `CreateWorkspaceBundle`, `DescribeWorkspaceBundles`, `UpdateWorkspaceBundle`, `DeleteWorkspaceBundle`             |
| Connect client add-in     | `CreateConnectClientAddIn`, `DescribeConnectClientAddIns`, `UpdateConnectClientAddIn`, `DeleteConnectClientAddIn` |
| Agentic context           | `CreateAgenticContext`, `GetAgenticContext`, `DeleteAgenticContext`                                               |
| Agent-enforced policy     | `CreateAgentEnforcedPolicy`, `BatchGetAgentEnforcedPolicy`, `DeleteAgentEnforcedPolicy`                           |
| WorkSpace-enforced policy | `CreateWorkspaceEnforcedPolicy`, `BatchGetWorkspaceEnforcedPolicy`, `DeleteWorkspaceEnforcedPolicy`               |
| Persona configuration     | `CreateAgenticPersonaConfiguration`, `BatchGetAgenticPersonaConfiguration`, `DeleteAgenticPersonaConfiguration`   |

All of them except the account link and the add-in also need `DescribeTags`, `CreateTags` and `DeleteTags`.
