import { IAMGroup, IAMUser } from "src/resources/iam";

export const example = (prefix: string) => {
  const user = new IAMUser("user", { config: { UserName: `${prefix}-user` } });
  const one = new IAMGroup("one", { config: { GroupName: `${prefix}-one` } });
  const two = new IAMGroup("two", { config: { GroupName: `${prefix}-two` } });
  const UserName = user.outputRef("UserName");
  return {
    // Each deploy declares both groups, whichever the user is in.
    dependencies: { one, two },
    config: { UserName, GroupName: one.outputRef("GroupName") },
    changed: { UserName, GroupName: two.outputRef("GroupName") },
    refusesReplace: "would take the permissions of the group away",
  };
};
