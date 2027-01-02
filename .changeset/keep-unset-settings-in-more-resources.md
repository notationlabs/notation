---
"@notation/aws": patch
---

Updates of these resources no longer remove what someone else has set and your code leaves out:

- `LambdaFunctionEventInvokeConfig` keeps its `DestinationConfig`.
- `AthenaDataCatalog` keeps the `sdk-version` of a Hive metastore.
- `RedshiftLogging` keeps the `S3KeyPrefix` and the `LogExports` of logs in S3.
- `SecretsManagerRotation` keeps the `Duration` of the window while the schedule stays the same.
- `TransferFamilyUser` keeps the `SecondaryGids` in its `PosixProfile`.
- `AWSConfigRemediationConfiguration` keeps the limits in `ExecutionControls`.
- `NetworkFirewallRuleGroup` keeps variables, reference sets, custom actions and the `SourceUpdateToken`.
- `EC2VerifiedAccessInstance` keeps the version of its logs, and the prefix and owner of their bucket.
- `EC2ClientVpnEndpoint` keeps the log stream, and whether the logs have the context of the authorization policy.
- `FSxVolume` keeps the SnapLock settings, such as the retention period. It doesn't send back `PrivilegedDelete`.
- `MQBroker` keeps the `ConsoleAccess` and `Groups` of its initial user when the password changes. This needs the permission `mq:DescribeUser`.
- `CodeBuildWebhook` and `CodeBuildManualWebhook` keep the `approverRoles` of `PullRequestBuildPolicy`.

Deploy still removes a setting that you delete from your code, or refuses if AWS can't remove it.
