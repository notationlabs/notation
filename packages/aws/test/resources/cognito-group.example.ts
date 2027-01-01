import { CognitoUserPool } from "src/resources/cognito-identity-provider";

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const config = {
    UserPoolId: pool.outputRef("Id"),
    GroupName: prefix,
    Description: "Can edit orders",
    Precedence: 10,
  };
  const { Description: _, ...changed } = { ...config, Precedence: 0 };
  return {
    dependencies: { pool },
    config,
    changed,
    drift: { ...changed, Precedence: 5 },
  };
}
