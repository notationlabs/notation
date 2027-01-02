# AWS Elemental MediaLive

MediaLive encodes live video. An input receives the video, and a channel encodes it. A multiplex combines several channels into one transport stream, in which each channel is a program. Create the inputs, channels and multiplexes outside Notation.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MediaLiveInputSecurityGroup`](#input-security-group) | The addresses that can send video to an input | **Untested** |
| [`MediaLiveMultiplexProgram`](#multiplex-program) | A program in a multiplex | **Untested** |

Elemental MediaLive is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-medialive")
```

Import the classes from the path of the service, `@notation/aws/resources/medialive`.

## Input security group

```ts [infra/broadcast.ts]
import { MediaLiveInputSecurityGroup } from "@notation/aws/resources/medialive";

export const studio = new MediaLiveInputSecurityGroup("broadcast:studio", {
  config: {
    WhitelistRules: [{ Cidr: "203.0.113.0/24" }],
    Tags: { team: "broadcast" },
  },
});
```

Both parameters are required, and `Tags` can be `{}`. Each update sends all rules and tags. AWS doesn't say whether an update removes tags that it leaves out. If a tag comes back in every plan, remove it in AWS.

Remove the group from its inputs before you delete it.

## Multiplex program

```ts [infra/broadcast.ts]
import { MediaLiveMultiplexProgram } from "@notation/aws/resources/medialive";

export const news = new MediaLiveMultiplexProgram("broadcast:news", {
  config: {
    MultiplexId: "1234567",
    ProgramName: "news",
    MultiplexProgramSettings: {
      ProgramNumber: 1,
      ServiceDescriptor: { ProviderName: "Example", ServiceName: "News" },
      VideoSettings: {
        StatmuxSettings: { MinimumBitrate: 1000000, MaximumBitrate: 8000000 },
      },
    },
  },
});
```

Deploy can change `MultiplexProgramSettings`, but not `MultiplexId` or `ProgramName`. Remove the channel from the program before you delete it.

## Permissions

Deploy needs these permissions of `medialive`:

- `CreateInputSecurityGroup`, `DescribeInputSecurityGroup`, `UpdateInputSecurityGroup`, `DeleteInputSecurityGroup` and `CreateTags` for an input security group
- `CreateMultiplexProgram`, `DescribeMultiplexProgram`, `UpdateMultiplexProgram` and `DeleteMultiplexProgram` for a program
