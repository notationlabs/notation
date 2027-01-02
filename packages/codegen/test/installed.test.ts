import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { draftFile } from "../src/write.ts";

// Drafts the installed blueprints that a hand-written resource follows and those that
// `refused` and `typeErrors` list, as the CLI drafts them, and pins what each
// drafts to or why it is refused. The packages install blueprints of many
// other services, which join when a resource follows them. A draft is
// pinned by a snapshot of its module, the sends that its requests leave out,
// and the errors of a typecheck of it in its provider package. A draft that
// typechecks can still be wrong: it is a start, which the TODOs say how to
// finish.

const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
const packages = path.join(repoDir, "packages");

/**
 * Why each refused blueprint is refused. The draft is refused where the
 * blueprint lacks what the draft needs, and its message says what.
 */
const refused: Record<string, string> = {
  "aws/appsync/api-key": "The blueprint has no read operation",
  "aws/appsync/graphql-schema": "The blueprint has no delete operation",
  "aws/athena/data-catalog":
    "UpdateDataCatalog sends Type, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateDataCatalog leaves Type unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateDataCatalog would",
  "aws/auto-scaling/auto-scaling-group":
    "DescribeAutoScalingGroups sends AutoScalingGroupNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/auto-scaling/instance-attachment":
    "AttachInstances sends InstanceIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/backup/vault-lock-configuration": "The blueprint has no read operation",
  "aws/batch/compute-environment":
    "UpdateComputeEnvironment sends context, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateComputeEnvironment leaves context unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateComputeEnvironment would",
  "aws/bedrock/guardrail-version": "The blueprint has no read operation",
  "aws/bedrock/imported-model": "The blueprint has no create operation",
  "aws/bedrock/model-import-job": "The blueprint has no delete operation",
  "aws/cloudwatch-logs/delivery-destination":
    "PutDeliveryDestination sends tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutDeliveryDestination leaves tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutDeliveryDestination would",
  "aws/cloudwatch-logs/delivery-source":
    "PutDeliverySource sends tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutDeliverySource leaves tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutDeliverySource would",
  "aws/cloudwatch-logs/destination": "The blueprint has no read operation",
  "aws/cloudwatch-logs/query-definition": "The blueprint has no read operation",
  "aws/cloudwatch-logs/resource-policy":
    "The blueprint aws/cloudwatch-logs/resource-policy has no calls",
  "aws/cloudwatch-logs/subscription-filter":
    "The blueprint has no read operation",
  "aws/cloudwatch/alarm":
    "DescribeAlarms sends AlarmNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/cloudwatch/anomaly-detector":
    "PutAnomalyDetector sends MetricCharacteristics, which the update can't send, since the param is immutable. The blueprint doesn't record that PutAnomalyDetector leaves MetricCharacteristics unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutAnomalyDetector would",
  "aws/cloudwatch/dashboard":
    "DeleteDashboards sends DashboardNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/cloudwatch/insight-rule": "The blueprint has no read operation",
  "aws/cloudwatch/tags":
    "TagResource sends Tags[].Key, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/cloudfront/function":
    "DeleteFunction sends ETag, which the request can't set",
  "aws/cloudfront/key-value-store":
    "DescribeKeyValueStore sends Name, which the request can't set",
  "aws/codebuild/project":
    "BatchGetProjects sends names[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/codebuild/source-credential": "The blueprint has no read operation",
  "aws/codebuild/webhook": "The blueprint has no read operation",
  "aws/cognito-identity-provider/group-membership":
    "The blueprint has no read operation",
  "aws/cognito-identity-provider/user-pool-domain":
    "DeleteUserPoolDomain sends UserPoolId, which the request can't set",
  "aws/cognito-identity/identity-pool-roles":
    "The blueprint has no delete operation",
  "aws/config-service/config-rule":
    "PutConfigRule sends RuleEvaluationVisibility, which the update can't send, since the param is immutable. The blueprint doesn't record that PutConfigRule leaves RuleEvaluationVisibility unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutConfigRule would",
  "aws/config-service/configuration-aggregator":
    "DescribeConfigurationAggregators sends ConfigurationAggregatorNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/config-service/configuration-recorder":
    "DeleteConfigurationRecorder sends name, which the request can't set",
  "aws/config-service/delivery-channel":
    "DescribeDeliveryChannels sends DeliveryChannelNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/config-service/conformance-pack":
    "PutConformancePack sends Source, which the update can't send, since the param is immutable. The blueprint doesn't record that PutConformancePack leaves Source unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutConformancePack would",
  "aws/config-service/organization-config-rule":
    "PutOrganizationConfigRule sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutOrganizationConfigRule leaves Tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutOrganizationConfigRule would",
  "aws/config-service/organization-conformance-pack":
    "PutOrganizationConformancePack sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutOrganizationConformancePack leaves Tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutOrganizationConformancePack would",
  "aws/config-service/retention-configuration":
    "DescribeRetentionConfigurations sends RetentionConfigurationNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/config-service/remediation-configuration":
    "PutRemediationConfigurations sends RemediationConfigurations[].ConfigRuleName, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/dax/cluster":
    "DescribeClusters sends ClusterNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/dynamodb/continuous-backups":
    "UpdateContinuousBackups sends PointInTimeRecoveryEnabled, which the request can't set",
  "aws/dynamodb/contributor-insights":
    "UpdateContributorInsights sends ContributorInsightsAction, which the request can't set",
  "aws/dynamodb/global-table": "The blueprint has no delete operation",
  "aws/dynamodb/tags":
    "UntagResource sends Tags[].Key, which the request can't set",
  "aws/dynamodb/time-to-live":
    "UpdateTimeToLive sends Enabled, which the request can't set",
  "aws/ec2/dhcp-options-association": "The blueprint has no read operation",
  "aws/ec2/elastic-ip-association": "The blueprint has no read operation",
  "aws/ec2/flow-log":
    "CreateFlowLogs sends ResourceIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/image":
    "DescribeImages sends ImageIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/instance":
    "DescribeInstances sends InstanceIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/internet-gateway-attachment": "The blueprint has no read operation",
  "aws/ec2/launch-template":
    "DescribeLaunchTemplates sends LaunchTemplateIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/network-acl-entry": "The blueprint has no read operation",
  "aws/ec2/route": "The blueprint has no read operation",
  "aws/ec2/route-table-association": "The blueprint has no read operation",
  "aws/ec2/security-group-rule":
    "ModifySecurityGroupRules sends SecurityGroupRules[].SecurityGroupRuleId, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/volume":
    "DescribeVolumes sends VolumeIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/volume-attachment": "The blueprint has no read operation",
  "aws/ec2/vpc-cidr-block-association": "The blueprint has no read operation",
  "aws/ec2/vpc-endpoint":
    "DeleteVpcEndpoints sends VpcEndpointIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ec2/vpc-endpoint-service":
    "DeleteVpcEndpointServiceConfigurations sends ServiceIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ecr/registry-scanning-configuration":
    "The blueprint has no create operation",
  "aws/ecr/replication-configuration": "The blueprint has no create operation",
  "aws/ecs/capacity-provider":
    "UpdateCapacityProvider sends name, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateCapacityProvider leaves name unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateCapacityProvider would",
  "aws/ecs/service":
    "UpdateService sends clusterArn, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateService leaves clusterArn unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateService would",
  "aws/ecs/task-definition":
    "DeleteTaskDefinitions sends taskDefinitions[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/ecs/task-set":
    "DescribeTaskSets sends clusterArn, which the request can't set",
  "aws/efs/backup-policy":
    "PutBackupPolicy sends Status, which the request can't set",
  "aws/efs/lifecycle-configuration":
    "PutLifecycleConfiguration sends LifecyclePolicies, which the request can't set",
  "aws/eks/identity-provider-config":
    "AssociateIdentityProviderConfig doesn't return type, a key that AWS assigns",
  "aws/elastic-beanstalk/environment":
    "DescribeEnvironments sends EnvironmentIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing-v2/listener":
    "DescribeListeners sends ListenerArns[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing-v2/listener-certificate":
    "The blueprint has no read operation",
  "aws/elastic-load-balancing-v2/listener-rule":
    "DescribeRules sends RuleArns[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing-v2/load-balancer":
    "DescribeLoadBalancers sends LoadBalancerArns[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing-v2/target-group":
    "DescribeTargetGroups sends TargetGroupArns[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing-v2/target-registration":
    "RegisterTargets sends Targets[].Id, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing/backend-server-policies":
    "The blueprint has no read operation",
  "aws/elastic-load-balancing/instance-registration":
    "RegisterInstancesWithLoadBalancer sends Instances[].InstanceId, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elastic-load-balancing/listener": "The blueprint has no read operation",
  "aws/elastic-load-balancing/load-balancer":
    "DescribeLoadBalancers sends LoadBalancerNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/elasticache/cache-parameter-group":
    "ModifyCacheParameterGroup sends Parameters, which the request can't set",
  "aws/emr/cluster":
    "ModifyCluster sends ExtendedSupport, which the update can't send, since the param is immutable. The blueprint doesn't record that ModifyCluster leaves ExtendedSupport unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names ModifyCluster would",
  "aws/fsx/file-system-alias":
    "AssociateFileSystemAliases sends Aliases[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/glue/registry":
    "GetRegistry sends RegistryId, which the request can't set",
  "aws/glue/resource-policy":
    "PutResourcePolicy doesn't return AccountScope, a key that AWS assigns",
  "aws/glue/schema": "GetSchema sends SchemaId, which the request can't set",
  "aws/guardduty/member":
    "CreateMembers sends AccountDetails[].AccountId, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/guardduty/organization-configuration":
    "The blueprint has no create operation",
  "aws/iam/access-key": "The blueprint has no read operation",
  "aws/iam/account-alias": "The blueprint has no read operation",
  "aws/iam/account-password-policy":
    "UpdateAccountPasswordPolicy doesn't return AccountScope, a key that AWS assigns",
  "aws/iam/group": "GetGroup sends GroupName, which the request can't set",
  "aws/iam/outbound-web-identity-federation":
    "EnableOutboundWebIdentityFederation doesn't return AccountScope, a key that AWS assigns",
  "aws/iam/service-linked-role": "The blueprint has no read operation",
  "aws/iam/signing-certificate": "The blueprint has no read operation",
  "aws/iam/ssh-public-key":
    "GetSSHPublicKey sends UserName, which the request can't set",
  "aws/iam/user": "DeleteUser sends UserName, which the request can't set",
  "aws/inspector2/filter":
    "ListFilters sends arns[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/kafka/replicator":
    "UpdateReplicationInfo sends CurrentVersion, which the request can't set",
  "aws/kafka/scram-secret-association":
    "BatchDisassociateScramSecret sends SecretArnList, which the request can't set",
  "aws/kinesis/stream":
    "CreateStream doesn't return StreamARN, a key that AWS assigns",
  "aws/kms/grant": "The blueprint has no read operation",
  "aws/lakeformation/data-cells-filter":
    "UpdateDataCellsFilter sends VersionId, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateDataCellsFilter leaves VersionId unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateDataCellsFilter would",
  "aws/lakeformation/data-lake-settings":
    "The blueprint has no create operation",
  "aws/lakeformation/lf-tag-assignment":
    "RemoveLFTagsFromResource sends LFTags, which the request can't set",
  "aws/lakeformation/permission-grant":
    "RevokePermissions sends Permissions, which the request can't set",
  "aws/lambda/version": "The blueprint has no read operation",
  "aws/lightsail/instance":
    "CreateInstances sends instanceNames[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/macie2/classification-job":
    "UpdateClassificationJob sends jobStatus, which the request can't set",
  "aws/network-firewall/logging-configuration":
    "UpdateLoggingConfiguration sends LogDestinationConfigs, which the request can't set",
  "aws/network-firewall/rule-group":
    "UpdateRuleGroup sends UpdateToken, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateRuleGroup leaves UpdateToken unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateRuleGroup would",
  "aws/opensearch/package-association":
    "AssociatePackage sends PrerequisitePackageIDList, which the update can't send, since the param is immutable. The blueprint doesn't record that AssociatePackage leaves PrerequisitePackageIDList unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names AssociatePackage would",
  "aws/opensearchserverless/access-policy":
    "UpdateAccessPolicy sends policyVersion, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateAccessPolicy leaves policyVersion unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateAccessPolicy would",
  "aws/opensearchserverless/lifecycle-policy":
    "UpdateLifecyclePolicy sends policyVersion, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateLifecyclePolicy leaves policyVersion unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateLifecyclePolicy would",
  "aws/opensearchserverless/security-policy":
    "UpdateSecurityPolicy sends policyVersion, which the update can't send, since the param is immutable. The blueprint doesn't record that UpdateSecurityPolicy leaves policyVersion unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names UpdateSecurityPolicy would",
  "aws/organizations/account":
    "MoveAccount sends ParentId, which the request can't set",
  "aws/organizations/resource-policy":
    "PutResourcePolicy sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutResourcePolicy leaves Tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutResourcePolicy would",
  "aws/rds/db-proxy-target":
    "RegisterDBProxyTargets returns RdsResourceId at DBProxyTargets[].RdsResourceId, in a list, so the draft can't tell which entry is the resource's",
  "aws/rds/db-proxy-target-group": "The blueprint has no create operation",
  "aws/rds/option-group":
    "ModifyOptionGroup sends Options[].OptionName, which the request can't set",
  "aws/redshift/cluster-parameter-group":
    "ModifyClusterParameterGroup sends Parameters, which the request can't set",
  "aws/redshift/snapshot-copy-configuration":
    "The blueprint has no read operation",
  "aws/route53/cidr-collection": "The blueprint has no read operation",
  "aws/route53/dnssec": "The blueprint has no create operation",
  "aws/route53/hosted-zone": "CreateHostedZone sends two values at VPC",
  "aws/route53/key-signing-key": "The blueprint has no read operation",
  "aws/route53/resource-record-set": "The blueprint has no read operation",
  "aws/route53/tag":
    "ChangeTagsForResource sends AddTags[].Key, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/route53resolver/firewall-config":
    "The blueprint has no create operation",
  "aws/route53resolver/firewall-domain-list":
    "UpdateFirewallDomains sends Domains, which the request can't set",
  "aws/route53resolver/firewall-rule-group-policy":
    "The blueprint has no delete operation",
  "aws/route53resolver/resolver-config":
    "The blueprint has no create operation",
  "aws/route53resolver/resolver-dnssec-config":
    "The blueprint has no create operation",
  "aws/route53resolver/resolver-query-log-config-policy":
    "The blueprint has no delete operation",
  "aws/route53resolver/resolver-rule-policy":
    "The blueprint has no delete operation",
  "aws/s3/accelerate-configuration":
    "PutBucketAccelerateConfiguration sends Status, which the request can't set",
  "aws/s3/bucket":
    "CreateBucket sends CreateBucketConfiguration as a value, and also values inside it",
  "aws/s3/object-lock-configuration": "The blueprint has no delete operation",
  "aws/s3/request-payment":
    "PutBucketRequestPayment sends Payer, which the request can't set",
  "aws/s3/versioning": "The blueprint has no delete operation",
  "aws/s3-control/tags":
    "UntagResource sends Tags[].Key, which the request can't set",
  "aws/secrets-manager/resource-policy":
    "PutResourcePolicy sends SecretARN, which the update can't send, since the param is immutable. The blueprint doesn't record that PutResourcePolicy leaves SecretARN unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutResourcePolicy would",
  "aws/secrets-manager/rotation": "The blueprint has no create operation",
  "aws/secrets-manager/secret-version": "The blueprint has no read operation",
  "aws/securityhub/automation-rule":
    "BatchUpdateAutomationRules sends Actions[].Type, a field of an entry of a list in Actions, which the request can't set",
  "aws/securityhub/configuration-policy-association":
    "AWS assigns TargetId and TargetType, but it can assign only one field of the key",
  "aws/securityhub/hub":
    "EnableSecurityHub doesn't return HubArn, a key that AWS assigns",
  "aws/securityhub/standard":
    "BatchEnableStandards sends StandardsSubscriptionRequests[].StandardsArn, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "aws/servicediscovery/http-namespace":
    "CreateHttpNamespace doesn't return Id, a key that AWS assigns",
  "aws/servicediscovery/private-dns-namespace":
    "The blueprint has no read operation",
  "aws/servicediscovery/public-dns-namespace":
    "The blueprint has no read operation",
  "aws/ses/active-receipt-rule-set": "The blueprint has no create operation",
  "aws/ses/configuration-set-event-destination":
    "The blueprint has no read operation",
  "aws/sesv2/email-identity-policy": "The blueprint has no read operation",
  "aws/sfn/state-machine-version": "The blueprint has no read operation",
  "aws/sns/topic": "CreateTopic sends two values at Tags",
  "aws/sns/topic-permission": "The blueprint has no read operation",
  "aws/sso-admin/account-assignment":
    "DeleteAccountAssignment sends TargetType, which the request can't set",
  "aws/ssm/association":
    "UpdateAssociation sends AssociationVersion, which the create doesn't send, and removes the value when the request leaves it out",
  "aws/ssm/default-patch-baseline": "The blueprint has no create operation",
  "aws/ssm/parameter":
    "PutParameter sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutParameter leaves Tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutParameter would",
  "aws/ssm/tags": "The blueprint has no read operation",
  "aws/transfer/ssh-public-key": "The blueprint has no read operation",
  "aws/wafv2/rule-group":
    "DeleteRuleGroup sends LockToken, which the request can't set",
  "aws/wafv2/web-acl":
    "DeleteWebACL sends LockToken, which the request can't set",
  "aws/workspaces/workspace":
    "CreateWorkspaces sends Tags[].Key, a field of an entry of a list in Tags, which the request can't set",
  "aws/workspaces/workspace-directory":
    "DescribeWorkspaceDirectories sends DirectoryIds[], but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "cloudflare/artifacts/token":
    "GET /accounts/{account_id}/artifacts/namespaces/{namespace}/repos/{name}/tokens sends repo, which the request can't set",
  "cloudflare/d1/insights-settings": "The blueprint has no create operation",
  "cloudflare/dns/dnssec": "The blueprint has no create operation",
  "cloudflare/dns/zone-dns-settings": "The blueprint has no create operation",
  "cloudflare/email-sending/message": "The blueprint has no delete operation",
  "cloudflare/hyperdrive/mtls-certificate-binding":
    "POST /accounts/{account_id}/hyperdrive/mtls/bind sends enabled, which the request can't set",
  "cloudflare/queues/queue-consumer":
    "PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id} sends type, which the update can't send, since the param is immutable. The blueprint doesn't record that PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id} leaves type unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id} would",
  "cloudflare/r2/catalog-maintenance": "The blueprint has no delete operation",
  "cloudflare/r2/job": "The blueprint has no delete operation",
  "cloudflare/r2/lifecycle":
    "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle sends rules, which the request can't set",
  "cloudflare/r2/local-uploads":
    "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/local-uploads sends enabled, which the request can't set",
  "cloudflare/r2/managed-domain":
    "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed sends enabled, which the request can't set",
  "cloudflare/rulesets/ruleset":
    "GET /accounts/{account_id}/rulesets/{ruleset_id} sends account_id, which the request can't set",
  "cloudflare/vectorize/vector":
    "POST /accounts/{account_id}/vectorize/v2/indexes/{index_name}/upsert sends body[].id, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "cloudflare/web-analytics/site":
    "PUT /accounts/{account_id}/rum/site_info/{site_id} sends zone_tag, which the update can't send, since the param is immutable. The blueprint doesn't record that PUT /accounts/{account_id}/rum/site_info/{site_id} leaves zone_tag unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PUT /accounts/{account_id}/rum/site_info/{site_id} would",
  "cloudflare/workers-builds/build": "The blueprint has no delete operation",
  "cloudflare/workers-builds/preview-build-config":
    "The blueprint has no create operation",
  "cloudflare/workers-builds/repo-connection":
    "The blueprint has no read operation",
  "cloudflare/workers-routing/custom-domain":
    "PUT /accounts/{account_id}/workers/domains sends hostname, which the update can't send, since the param is immutable. The blueprint doesn't record that PUT /accounts/{account_id}/workers/domains leaves hostname unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PUT /accounts/{account_id}/workers/domains would",
  "cloudflare/workflows/settings": "The blueprint has no create operation",
  "cloudflare/workflows/version": "The blueprint has no create operation",
  "cloudflare/zones/setting": "The blueprint has no create operation",
};

/**
 * The type errors of each draft that doesn't typecheck in its provider
 * package, by blueprint id, as `TS2322` and the start of the message.
 *
 * - `Cannot find module 'src/api/...'`: the provider package has no client for
 *   the service yet. Add the client before you use the draft.
 * - `Type '(key: ...'`: the read returns a value that the draft's schema
 *   doesn't allow, usually `null`.
 */
const typeErrors: Record<string, string[]> = {
  // The read returns the whole `config`, whose `redirect_url` is only an output.
  "cloudflare/access/identity-provider": [
    "TS2322 Type '(key: { readonly AccountId: string; readonly IdentityProviderId: ",
  ],
  // The read returns null for some outputs, such as the original name servers.
  "cloudflare/zones/zone": [
    "TS2322 Type '(key: { readonly ZoneId: string; }) => Promise<{ ZoneId: string; ",
  ],
  // The read needs the ARN in a list.
  "aws/batch/scheduling-policy": ["TS2769 No overload matches this call."],
  // `Groups` is a list, and the draft derives one ID from the security group.
  // The blueprint's type of the answer has no members for a group.
  "aws/ec2/network-interface": [
    "TS2322 Type '(string | undefined)[] | undefined'",
    "TS2322 Type 'Promise<{ Groups: string; SubnetId: string; }>'",
  ],
  // The search for a route needs `Filters`, which the draft doesn't send.
  "aws/ec2/transit-gateway-route": ["TS2769 No overload matches this call"],
  // `SubnetIds` is a list, and the draft derives one ID from the subnet.
  "aws/ec2/transit-gateway-vpc-attachment": [
    "TS2322 Type 'Promise<{ TransitGatewayId: string; SubnetIds: string; }>'",
  ],
  // A rule takes one of three match sources, and the draft sends each of them.
  "aws/route53resolver/firewall-rule": [
    "TS2322 Type '{ FirewallRuleGroupId: string; FirewallDomainListId: string; ",
  ],
  // `SecurityGroupIds` is a list, and the draft derives one ID.
  "aws/route53resolver/resolver-endpoint": [
    "TS2322 Type 'Promise<{ SecurityGroupIds: string; ",
  ],
  // A call adds accounts or removes them, and the blueprint has no field for the
  // two lists. So the draft sends neither.
  "aws/ssm/document-permission": [
    "TS2322 Type '{ Name: string; PermissionType: \"Share\"; }'",
    "TS2322 Type '{ Name: string; PermissionType: \"Share\"; }'",
    "TS2769 No overload matches this call",
  ],
  // A document can require other documents, so the draft imports
  // `SystemsManagerDocumentInstance`, which it also declares.
  "aws/ssm/document": ["TS2440 Import declaration conflicts"],
  // Each update needs `enabled`, which the blueprint has no field for.
  "aws/cloudwatch-logs/log-anomaly-detector": [
    "TS2741 Property 'enabled' is missing",
  ],
  // `FolderArns` is a list, and the draft derives one ARN from the folder.
  "aws/quicksight/data-set": [
    "TS2322 Type 'Promise<{ AwsAccountId: string; FolderArns: string",
  ],
  // The create and the delete need `ClientToken`, which the blueprint has no
  // field for. AWS returns the token of a request in place of the access point.
  "aws/s3-control/multi-region-access-point": [
    "TS2741 Property 'ClientToken' is missing",
    "TS2769 No overload matches this call",
  ],
  // `SubnetIds` and `SecurityGroupIds` are lists, and the draft derives one ID.
  "aws/sagemaker/domain": [
    "TS2322 Type 'Promise<{ SubnetIds: string; VpcId: string; ",
  ],
  "aws/sagemaker/notebook-instance": [
    "TS2322 Type 'Promise<{ SubnetId: string; SecurityGroupIds: string; ",
  ],
  // `DataReplicationPrimaryBrokerArn` names another broker, and the draft takes
  // each ID of a list from one other resource.
  "aws/mq/broker": [
    "TS2440 Import declaration conflicts",
    "TS2322 Type 'Promise<{ SecurityGroups: string; ",
  ],
  // `VpcSecurityGroupIds` is a list, and the draft derives one ID.
  "aws/database-migration-service/replication-instance": [
    "TS2322 Type 'Promise<{ ReplicationSubnetGroupIdentifier: string; ",
  ],
  // The draft also refers to a template as the source of a copy. Its option
  // settings can lack the names that the client requires.
  "aws/elastic-beanstalk/configuration-template": [
    "TS2440 Import declaration conflicts",
    "TS2322 Type '{ ApplicationName: string; TemplateName: string; ",
  ],
  // A disk can be a copy of another disk.
  "aws/lightsail/disk": ["TS2440 Import declaration conflicts"],
  // The draft takes each ID of a list from one other resource.
  "aws/elasticache/cache-cluster": [
    "TS2322 Type 'Promise<{ ReplicationGroupId: string; ",
  ],
  "aws/memorydb/cluster": [
    "TS2322 Type 'Promise<{ MultiRegionClusterName: string; ",
  ],
  "aws/elasticache/replication-group": [
    "TS2741 Property 'ApplyImmediately' is missing",
    "TS2322 Type 'Promise<{ PrimaryClusterId: string; ",
  ],
  // `EKSCluster` names the output `Name`, and the draft takes one subnet where
  // EKS takes a list.
  "aws/eks/node-group": [
    "TS2322 Type 'Promise<{ ClusterName: any; NodeRole: ",
    "TS2339 Property 'ClusterName' does not exist",
  ],
  // The draft takes one user where ElastiCache takes a list.
  "aws/elasticache/user-group": [
    "TS2322 Type 'Promise<{ UserIds: string; }>' is not assignable",
  ],
  // The draft returns the output of RequestCertificate, where the client types
  // `CertificateArn` as optional.
  "aws/acm/certificate": ["TS2322 Type '(params: { readonly DomainName: "],
  // `OpenIdConnectProviderARNs` and `SamlProviderARNs` are lists, and the draft
  // derives one ARN for each.
  "aws/cognito-identity/identity-pool": [
    "TS2322 Type 'Promise<{ OpenIdConnectProviderARNs: string; ",
  ],
  // `RequestModels` maps content types to model names. The draft sets it to the
  // name of one model.
  "aws/apigatewayv2/route": [
    "TS2322 Type 'Promise<{ ApiId: string; RequestModels: string; }>'",
  ],
  // The draft calls DescribeStateMachine without the ARN.
  // RequestModels and ResponseModels are maps, and the drafts derive one model.
  "aws/api-gateway/method-response": [
    "TS2322 Type 'Promise<{ RestApiId: string; ResponseModels: string; ",
  ],
  // The draft imports its own class for the resource above it.
  "aws/api-gateway/resource": ["TS2440 Import declaration conflicts"],
  "aws/api-gateway/resource-method": [
    "TS2322 Type 'Promise<{ RestApiId: string; AuthorizerId: string; ",
  ],
  "aws/sfn/state-machine": ["TS2769 "],
  // `ECRRepository` is always in the registry of the account that deploys.
  "aws/ecr/lifecycle-policy": ["TS2339 Property 'RegistryId' does not exist"],
  "aws/ecr/repository-policy": ["TS2339 Property 'RegistryId' does not exist"],
  // The drafts take the ID of a security group where RDS takes a list. The
  // client also exports `RDSDBInstanceInstance`, which a draft declares.
  "aws/rds/db-cluster": ["TS2322 Type 'Promise<{ DBSubnetGroupName: string; "],
  "aws/rds/db-instance": [
    "TS2440 Import declaration conflicts",
    "TS2322 Type 'Promise<{ DBClusterIdentifier: string; ",
  ],
  // The draft returns an engine version that the client types as optional, and
  // sends an update without the settings that the client requires.
  "aws/athena/workgroup": [
    "TS2322 Type '{ EngineVersion: ",
    "TS2322 Type '{ EnforceWorkGroupConfiguration: ",
  ],
  // A create takes exactly one destination, and the draft sends all of them.
  "aws/firehose/delivery-stream": [
    "TS2322 Type '{ DeliveryStreamName: string;",
  ],
  // The client requires the name in each format of a classifier, and the draft
  // has one name next to them.
  "aws/glue/classifier": [
    "TS2322 Type '{ Classification: string; GrokPattern: ",
    "TS2322 Type '{ Classification: string; RowTag: ",
    "TS2322 Type '{ JsonPath: ",
    "TS2741 Property 'Name' is missing",
    "TS2322 Type '{ Classification: string; GrokPattern: ",
    "TS2322 Type '{ Classification: string; RowTag: ",
    "TS2322 Type '{ JsonPath: ",
    "TS2741 Property 'Name' is missing",
  ],
  // These blueprints also refer to another resource of their own kind, such as
  // the source of a copy. The draft imports the type that it declares.
  "aws/glue/table": ["TS2440 Import declaration conflicts"],
  "aws/rds/db-cluster-snapshot": ["TS2440 Import declaration conflicts"],
  "aws/rds/db-snapshot": ["TS2440 Import declaration conflicts"],
  "aws/neptune/db-cluster-parameter-group": [
    "TS2440 Import declaration conflicts",
  ],
  "aws/neptune/db-parameter-group": ["TS2440 Import declaration conflicts"],
  "aws/neptune/db-instance": ["TS2440 Import declaration conflicts"],
  "aws/neptune/db-cluster": [
    "TS2440 Import declaration conflicts",
    "TS2322 Type 'Promise<{ DBClusterParameterGroup: string; ",
  ],
  // The drafts take one ID where the service takes a list.
  "aws/redshift-serverless/namespace": ["TS2322 Type 'Promise<{ KmsKeyId: "],
  "aws/redshift-serverless/workgroup": [
    "TS2322 Type 'Promise<{ NamespaceName: string; SecurityGroupIds: string; ",
  ],
  // A volume can have a parent volume, so the draft imports the type that it
  // declares.
  "aws/fsx/volume": ["TS2440 Import declaration conflicts"],
  // The draft takes one subnet and one security group where FSx takes lists.
  "aws/fsx/file-system": ["TS2322 Type 'Promise<{ SubnetIds: string; "],
  // The draft calls DescribeVpcEndpoints without the IDs, which are a list.
  "aws/opensearch/vpc-endpoint": ["TS2769 No overload matches this call."],
  // The drafts give members that the client requires as optional.
  "aws/s3/logging": ["TS2769 No overload matches this call."],
  "aws/s3/notification-configuration": [
    "TS2769 No overload matches this call.",
  ],
  // The draft calls SetSubscriptionAttributes without the attribute.
  "aws/sns/subscription": ["TS2741 Property 'AttributeName' is missing"],
  // The draft calls UntagResource without the keys.
  "aws/kinesis/resource-tags": ["TS2769 "],
  // The client has a type for each `Type` of a health check. It also exports
  // `AmazonRoute53HealthCheckInstance`, which the draft declares.
  "aws/route53/health-check": [
    "TS2440 Import declaration conflicts",
    "TS2322 Type '{ IPAddress: ",
  ],
  // The draft calls UpdateUser without the list of operations.
  "aws/identitystore/user": ["TS2741 Property 'Operations' is missing"],
  // The draft calls ListPoliciesForTarget without the type of the policy.
  "aws/organizations/policy-attachment": [
    "TS2769 No overload matches this call.",
  ],
  // `AccessApplication` names the output `AppId`.
  "cloudflare/access/application-policy": [
    "TS2339 Property 'ApplicationId' does not exist",
  ],
  "cloudflare/artifacts/repository": ["TS2322 Type '(key: "],
  // `D1Database` names the output `DatabaseId`.
  "cloudflare/d1/database-tags": ["TS2339 Property 'Uuid' does not exist"],
  // The create returns `uuid`, which the client types as optional.
  "cloudflare/d1/database": ["TS2322 Type '(params: "],
  "cloudflare/email-sending/suppression": [
    "TS2307 Cannot find module 'src/api/email-sending'",
  ],
  "cloudflare/r2/event-notification": [
    "TS2339 Property 'ruleId' does not exist",
  ],
  "cloudflare/r2/sippy": [
    "TS2339 Property 'bucket' does not exist",
    "TS2339 Property 'region' does not exist",
    "TS2339 Property 'bucketUrl' does not exist",
    "TS2339 Property 'accessKeyId' does not exist",
    "TS2339 Property 'secretAccessKey' does not exist",
    "TS2339 Property 'accountName' does not exist",
    "TS2339 Property 'container' does not exist",
    "TS2339 Property 'accountKey' does not exist",
    "TS2339 Property 'sasToken' does not exist",
    "TS2339 Property 'clientEmail' does not exist",
    "TS2339 Property 'privateKey' does not exist",
    "TS2339 Property 'bucket' does not exist",
    "TS2339 Property 'region' does not exist",
    "TS2339 Property 'bucketUrl' does not exist",
    "TS2339 Property 'accessKeyId' does not exist",
    "TS2339 Property 'secretAccessKey' does not exist",
    "TS2339 Property 'accountName' does not exist",
    "TS2339 Property 'container' does not exist",
    "TS2339 Property 'accountKey' does not exist",
    "TS2339 Property 'sasToken' does not exist",
    "TS2339 Property 'clientEmail' does not exist",
    "TS2339 Property 'privateKey' does not exist",
  ],
  "cloudflare/tokens/account-token": ["TS2322 Type '(key: "],
  "cloudflare/tokens/user-token": ["TS2322 Type '(key: "],
  "cloudflare/vectorize/index": ["TS2322 Type '{ dimensions?: "],
  "cloudflare/workers-builds/build-token": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
  ],
  "cloudflare/workers-builds/deploy-hook": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
  ],
  "cloudflare/workers-builds/environment-variables": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
    "TS2322 Type '{ [x: string]: ",
    "TS2322 Type '{ [x: string]: ",
    "TS18048 'output' is possibly 'undefined'.",
  ],
  "cloudflare/workers-builds/trigger": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
    "TS2322 Type '(key: ",
  ],
  "cloudflare/workers-builds/worker-build-config": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
  ],
  "cloudflare/workflows/instance": [
    "TS2741 Property 'status' is missing in type '{ account_id: string; workflow_name: string; instance_id: string; }' but required in type 'ChangeInstanceStatusInput'.",
    "TS2322 Type '(key: ",
  ],
  "cloudflare/workflows/workflow": ["TS2322 Type '(key: "],
};

// The blueprints in the layouts of the AWS packages, a package for each
// service with its blueprints flat, and of the Cloudflare package, a directory
// for each service. Each file is found through the provider package's
// node_modules, so that a related blueprint of another service is found next
// to it, as the CLI finds it.
function installed(): string[] {
  const aws = path.join(packages, "aws/node_modules/@notation");
  const cloudflare = path.join(
    packages,
    "cloudflare/node_modules/@notation/blueprints-cloudflare",
  );
  const json = (dir: string) =>
    fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".json") && file !== "package.json")
      .map((file) => path.join(dir, file));

  return [
    ...fs
      .readdirSync(aws)
      .filter((name) => name.startsWith("blueprints-aws-"))
      .flatMap((name) => json(path.join(aws, name))),
    ...fs
      .readdirSync(cloudflare, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "dist")
      .flatMap((entry) => json(path.join(cloudflare, entry.name))),
  ];
}

const idOf = (file: string): string =>
  JSON.parse(fs.readFileSync(file, "utf8")).id;

/** The ids that the doc comments of the resources name with a version. */
function followed(): string[] {
  return fs
    .globSync("*/src/resources/**/*.ts", { cwd: packages })
    .flatMap((file) => {
      // generate.test.ts checks the final module against its decisions.
      if (
        fs.existsSync(
          path.join(packages, file.replace(/\.ts$/, ".resource.json")),
        )
      ) {
        return [];
      }
      const source = fs.readFileSync(path.join(packages, file), "utf8");
      // Joins the lines of a comment, because a line can end inside the phrase.
      const text = source.replace(/\n\s*(\/\/|\*) ?/g, " ");
      return [
        ...text.matchAll(/`((?:aws|cloudflare)\/[\w/-]+)`,? at version\s/g),
      ].map(([, id]) => id!);
    });
}

const ids = new Set([
  ...followed(),
  ...Object.keys(refused),
  ...Object.keys(typeErrors),
]);
const files = installed().filter((file) => ids.has(idOf(file)));

describe("the installed blueprints", () => {
  it("include each blueprint that is followed or listed here", () => {
    expect(files.map(idOf).sort()).toEqual([...ids].sort());
  });
});

describe.each(files.map((file) => ({ id: idOf(file), file })))(
  "the installed blueprint $id",
  ({ id, file }) => {
    const reason = refused[id];

    if (reason) {
      it("is refused, with the reason", () => {
        expect(() => draftFile(file, repoDir)).toThrow(reason);
      });
      return;
    }

    it("drafts its resource module", async () => {
      const { draft } = draftFile(file, repoDir);
      const code = await format(draft.code, { parser: "typescript" });
      await expect(code).toMatchFileSnapshot(
        `__snapshots__/installed/${draft.packageName}/${draft.path.replace(/^src\/resources\//, "")}.snap`,
      );
    });
  },
);

const drafted = files
  .map((file) => ({ id: idOf(file), file }))
  .filter(({ id }) => !refused[id])
  .map(({ id, file }) => ({ id, ...draftFile(file, repoDir) }));

describe("the installed drafts", () => {
  it("name each send that their requests leave out", async () => {
    const lines = drafted.flatMap(({ id, draft }) =>
      draft.omitted.map(
        (entry) =>
          `${id} ${entry.operation}: ${entry.call} leaves out ${entry.path}, ${entry.reason}`,
      ),
    );
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(
      "__snapshots__/installed/omitted.txt.snap",
    );
  });

  // Each package's drafts are written to a directory in its node_modules,
  // which resolves the package's imports as its own modules do, and checked
  // with the package's compiler options. The package's dependencies must be
  // built, as `pok build` builds them.
  it.each(["aws", "cloudflare"])(
    "typecheck in the %s package, but for the pinned errors",
    (packageName) => {
      const packageDir = path.join(packages, packageName);
      // A fresh install has no node_modules/.cache.
      const cache = path.join(packageDir, "node_modules/.cache");
      fs.mkdirSync(cache, { recursive: true });
      const dir = fs.mkdtempSync(path.join(cache, "codegen-drafts-"));
      try {
        const ofPackage = drafted.filter(
          ({ draft }) => draft.packageName === packageName,
        );
        const fileOf = new Map<string, string>();
        for (const { id, draft } of ofPackage) {
          const file = `${id.replaceAll("/", "__")}.ts`;
          fs.writeFileSync(path.join(dir, file), draft.code);
          fileOf.set(file, id);
        }
        fs.writeFileSync(
          path.join(dir, "tsconfig.json"),
          JSON.stringify({
            extends: path.relative(dir, path.join(packageDir, "tsconfig.json")),
            compilerOptions: { types: ["node"] },
            files: [...fileOf.keys()],
          }),
        );

        const errors: Record<string, string[]> = {};
        for (const line of typecheck(dir)) {
          const match =
            /^(?:.*\/)?([^/(]+)\(\d+,\d+\): error (TS\d+): (.*)$/.exec(line);
          const id = match && fileOf.get(match[1]!);
          if (!id) {
            throw new Error(`The typecheck failed outside the drafts: ${line}`);
          }
          (errors[id] ??= []).push(`${match[2]} ${match[3]}`);
        }

        for (const { id } of ofPackage) {
          const expected = (typeErrors[id] ?? []).map((error) =>
            expect.stringContaining(error),
          );
          expect(errors[id] ?? [], id).toEqual(expected);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

/** The error lines of a typecheck of the project in `dir`. */
function typecheck(dir: string): string[] {
  const tsc = path.join(repoDir, "node_modules/.bin/tsc");
  try {
    execFileSync(tsc, ["--noEmit", "--pretty", "false", "-p", dir], {
      cwd: repoDir,
      encoding: "utf8",
    });
    return [];
  } catch (error) {
    const output = String((error as { stdout?: string }).stdout ?? "");
    return output.split("\n").filter((line) => line.includes(": error TS"));
  }
}
