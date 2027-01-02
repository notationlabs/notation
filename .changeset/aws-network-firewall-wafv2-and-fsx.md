---
"@notation/aws": minor
---

Add 10 AWS resources. All are Untested, so plan and deploy refuse to replace them, and none has a Blood version.

- Network Firewall: `NetworkFirewallFirewall`, `NetworkFirewallRuleGroup`, `NetworkFirewallLoggingConfiguration` and `NetworkFirewallResourcePolicy`
- AWS WAF: `WAFV2RuleGroup`, `WAFV2LoggingConfiguration` and `WAFV2PermissionPolicy`
- Amazon FSx: `FSxFileSystem`, `FSxVolume` and `FSxFileSystemAlias`

Destroying a file system or a volume deletes its files. Both need `SkipFinalBackup`, which says whether AWS makes a last backup first. Deploy lowers the `AutomaticBackupRetentionDays` of a file system only with `DeleteOlderBackups: true`, because this can delete automatic backups.

All three services are optional. Install the package of the service, such as `@notation/blueprints-aws-fsx`, and import the classes from its path, such as `@notation/aws/resources/fsx`.
