import { ElastiCacheUser } from "src/resources/elasticache";

export function example(prefix: string) {
  const user = (id: string) =>
    new ElastiCacheUser(id, {
      config: {
        UserId: `${prefix}-${id}`,
        UserName: `${prefix}-${id}`,
        Engine: "valkey",
        AccessString: "on ~* +@read",
        AuthenticationMode: { Type: "iam" },
      },
    });
  const one = user("one");
  const two = user("two");
  const fixed = { UserGroupId: prefix, Engine: "valkey" as const };
  return {
    dependencies: { one, two },
    config: {
      ...fixed,
      UserIds: [one.outputRef("UserId")],
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      UserIds: [two.outputRef("UserId"), one.outputRef("UserId")],
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      UserIds: [two.outputRef("UserId")],
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 300,
  };
}
