import { CognitoUserPool } from "src/resources/cognito-identity-provider";

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const read = { ScopeName: "read", ScopeDescription: "Read orders" };
  const write = { ScopeName: "write", ScopeDescription: "Change orders" };
  const config = {
    UserPoolId: pool.outputRef("Id"),
    Identifier: `https://${prefix}.example`,
    Name: prefix,
    // Not in alphabetical order, so that the unchanged deploy shows whether
    // another order counts as a change.
    Scopes: [write, read],
  };
  return {
    dependencies: { pool },
    config,
    changed: { ...config, Name: `${prefix} orders`, Scopes: [read] },
    // In the order that Cognito returns, because the test compares it strictly.
    drift: { ...config, Scopes: [read, write] },
  };
}
