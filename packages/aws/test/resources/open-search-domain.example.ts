import { getAwsAccountId } from "src/resources/context";
import { region } from "../e2e";

const account = await getAwsAccountId();

const policy = (DomainName: string, Action: string) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { AWS: `arn:aws:iam::${account}:root` },
      Action,
      Resource: `arn:aws:es:${region}:${account}:domain/${DomainName}/*`,
    },
  ],
});

export function example(prefix: string) {
  const fixed = {
    DomainName: prefix,
    EngineVersion: "OpenSearch_2.19",
    ClusterConfig: {
      InstanceType: "t3.small.search" as const,
      InstanceCount: 1,
    },
    EBSOptions: {
      EBSEnabled: true,
      VolumeType: "gp3" as const,
      VolumeSize: 10,
    },
    EncryptionAtRestOptions: { Enabled: true },
    NodeToNodeEncryptionOptions: { Enabled: true },
  };
  const endpoint = {
    EnforceHTTPS: true,
    TLSSecurityPolicy: "Policy-Min-TLS-1-2-2019-07" as const,
  };
  return {
    config: {
      ...fixed,
      DomainEndpointOptions: endpoint,
      AccessPolicies: policy(prefix, "es:ESHttpGet"),
      SoftwareUpdateOptions: { AutoSoftwareUpdateEnabled: false },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      DomainEndpointOptions: {
        ...endpoint,
        TLSSecurityPolicy: "Policy-Min-TLS-1-2-PFS-2023-10" as const,
      },
      AccessPolicies: policy(prefix, "es:ESHttp*"),
      SoftwareUpdateOptions: { AutoSoftwareUpdateEnabled: true },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      DomainEndpointOptions: endpoint,
      AccessPolicies: policy(prefix, "es:ESHttpHead"),
      SoftwareUpdateOptions: { AutoSoftwareUpdateEnabled: false },
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about a quarter of an hour.
    recreate: false,
    timeout: 3600,
  };
}
