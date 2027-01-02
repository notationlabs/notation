import {
  CognitoGroup,
  CognitoUser,
  CognitoUserPool,
} from "src/resources/cognito-identity-provider";

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", {
    config: { PoolName: prefix, UsernameAttributes: ["email"] },
  });
  const UserPoolId = pool.outputRef("Id");
  const user = new CognitoUser("user", {
    config: {
      UserPoolId,
      Username: `${prefix}@shop.example`,
      MessageAction: "SUPPRESS",
    },
  });
  const group = (name: string) =>
    new CognitoGroup(name, {
      config: { UserPoolId, GroupName: `${prefix}-${name}` },
    });
  const staff = group("staff");
  const admins = group("admins");
  const member = { UserPoolId, Username: user.outputRef("Id") };
  return {
    dependencies: { pool, user, staff, admins },
    config: { ...member, GroupName: staff.outputRef("GroupName") },
    changed: { ...member, GroupName: admins.outputRef("GroupName") },
    refusesReplace: "takes the user out of the group",
  };
}
