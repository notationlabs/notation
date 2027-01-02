import { IAMUser } from "src/resources/iam";

// IAM creates only active keys, so the key is active in each config that deploy
// can create it from. Only the change outside deploy turns it off.
export const example = (prefix: string) => {
  const user = new IAMUser("user", { config: { UserName: `${prefix}-user` } });
  const UserName = user.outputRef("UserName");
  return {
    config: { UserName },
    changed: { UserName, Status: "Active" as const },
    drift: { UserName, Status: "Inactive" as const },
  };
};
