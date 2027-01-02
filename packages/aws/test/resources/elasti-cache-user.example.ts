import { randomPassword } from "../password";

export function example(prefix: string) {
  const one = randomPassword("one");
  const two = randomPassword("two");
  const fixed = {
    UserId: prefix,
    UserName: prefix,
    Engine: "valkey" as const,
    AuthenticationMode: { Type: "password" as const },
  };
  return {
    dependencies: { one, two },
    config: {
      ...fixed,
      AccessString: "on ~shop:* +@read",
      Passwords: [one.credentials.value],
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      AccessString: "on ~shop:* ~cart:* -@all +@read +@write",
      Passwords: [two.credentials.value, one.credentials.value],
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      AccessString: "off ~* +@all",
      Passwords: [two.credentials.value, one.credentials.value],
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 300,
  };
}
