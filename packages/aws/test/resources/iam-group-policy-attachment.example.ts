import { IAMGroup, IAMPolicy } from "src/resources/iam";
import { denyPolicy } from "./iam-deny-policy";

export const example = (prefix: string) => {
  const group = new IAMGroup("group", {
    config: { GroupName: `${prefix}-group` },
  });
  const one = new IAMPolicy("one", { config: denyPolicy(`${prefix}-one`) });
  const two = new IAMPolicy("two", { config: denyPolicy(`${prefix}-two`) });
  const GroupName = group.outputRef("GroupName");
  return {
    // Each deploy declares both policies, whichever the group has.
    dependencies: { one, two },
    config: { GroupName, PolicyArn: one.outputRef("Arn") },
    changed: { GroupName, PolicyArn: two.outputRef("Arn") },
    refusesReplace: "would take the permissions of the policy away",
  };
};
