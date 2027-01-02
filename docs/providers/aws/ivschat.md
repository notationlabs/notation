# Amazon IVS Chat

Amazon IVS Chat adds live chat to a video stream. Clients connect to a chat room, and a logging configuration saves what they write.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                   | Manages                               | Status       |
| :------------------------------------------------------ | :------------------------------------ | :----------- |
| [`IVSChatRoom`](#room)                                  | A chat room                           | **Untested** |
| [`IVSChatLoggingConfiguration`](#logging-configuration) | Where the messages of rooms are saved | **Untested** |

IVS Chat is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ivschat")
```

Import the classes from the path of the service, `@notation/aws/resources/ivschat`.

## Logging configuration

```ts [infra/chat.ts]
import { IVSChatLoggingConfiguration } from "@notation/aws/resources/ivschat";

export const chatLog = new IVSChatLoggingConfiguration("chat:log", {
  config: {
    LoggingConfigurationName: "shop-chat",
    DestinationConfiguration: {
      cloudWatchLogs: { logGroupName: "/shop/chat" },
    },
  },
});
```

`DestinationConfiguration` is required, and has one of `cloudWatchLogs`, `s3` with a `bucketName`, or `firehose` with a `deliveryStreamName`. The destination must be in the same account and region. Deploy waits until the configuration is active.

AWS refuses to delete a configuration that a room uses. The saved messages stay at the destination after a destroy.

## Room

```ts [infra/chat.ts]
import { IVSChatRoom } from "@notation/aws/resources/ivschat";

export const room = new IVSChatRoom("chat:launch", {
  config: {
    RoomName: "launch",
    MaximumMessageLength: 200,
    LoggingConfigurationIdentifiers: [chatLog.outputRef("Arn")],
  },
});
```

Every parameter is optional and can change. `MaximumMessageRatePerSecond` is 10 by default, and `MaximumMessageLength` is 500. `MessageReviewHandler` names a Lambda function in `uri` that checks each message, and a `fallbackResult` of `"ALLOW"` or `"DENY"` for when the function fails.

**Deploy refuses to remove `RoomName`, `MessageReviewHandler` or `LoggingConfigurationIdentifiers`**, because AWS doesn't say how an update removes them. AWS deletes a room that has had no connections or updates for 24 months, and the next deploy then creates a new one.

## After an interrupted create

Names don't have to be unique. AWS assigns the ID. If a deploy stops during the create, look for the resource in AWS before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `ivschat`:

| Resource              | Permissions                                                                                                         |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------ |
| Room                  | `CreateRoom`, `GetRoom`, `UpdateRoom`, `DeleteRoom`                                                                 |
| Logging configuration | `CreateLoggingConfiguration`, `GetLoggingConfiguration`, `UpdateLoggingConfiguration`, `DeleteLoggingConfiguration` |
| Either with `Tags`    | `TagResource`, `UntagResource`                                                                                      |
