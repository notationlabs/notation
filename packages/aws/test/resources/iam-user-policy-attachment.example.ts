import { IAMPolicy, IAMUser } from "src/resources/iam";
import { denyPolicy } from "./iam-deny-policy";

export const example = (prefix: string) => {
  const user = new IAMUser("user", { config: { UserName: `${prefix}-user` } });
  const one = new IAMPolicy("one", { config: denyPolicy(`${prefix}-one`) });
  const two = new IAMPolicy("two", { config: denyPolicy(`${prefix}-two`) });
  const UserName = user.outputRef("UserName");
  return {
    // Each deploy declares both policies, whichever the user has.
    dependencies: { one, two },
    config: { UserName, PolicyArn: one.outputRef("Arn") },
    changed: { UserName, PolicyArn: two.outputRef("Arn") },
    refusesReplace: "would take the permissions of the policy away",
  };
};
