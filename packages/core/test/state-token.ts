import { credentialSourceResource, stateless } from "@notation/resource";
import { string } from "valibot";

export function tokenSource(value: string) {
  return credentialSourceResource<{ Params: {}; Value: string }>({
    deletes: false,
    type: "test/state/Token",
    provider: "test",
  })
    .defineSchema({
      revision: {
        propertyType: "computed",
        presence: "required",
        value: string(),
      },
      value: { propertyType: "credential", value: string() },
    } as const)
    .defineOperations({
      read: async () => ({ revision: "1" }),
      loadCredential: async () => value,
    });
}

export function readOnlyToken(value: string) {
  const Token = stateless(tokenSource(value), { config: [], deploy: "source" });
  return new Token("state-token", {}).credentials.value;
}
