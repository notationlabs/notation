import { CognitoUserPool } from "src/resources/cognito-identity-provider";

// A prefix on Cognito's own domain. A domain of your own needs a certificate and
// a DNS record.
export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const config = { UserPoolId: pool.outputRef("Id"), Domain: prefix };
  return {
    dependencies: { pool },
    config,
    changed: { ...config, ManagedLoginVersion: 2 as const },
    // The first config has no version, so this doesn't count as a late read.
    drift: { ...config, ManagedLoginVersion: 1 as const },
  };
}
