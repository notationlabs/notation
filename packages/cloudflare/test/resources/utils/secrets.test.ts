import { expect, it } from "vitest";
import { checkedSecrets, withSecrets } from "src/resources/utils/secrets";

const config = { id: "a", auth: { user: "u", token: "secret" } };

it("adds a secret only to an object that the read returned", () => {
  const paths = ["auth.token"];
  expect(
    withSecrets({ id: "b", auth: { user: "v", token: "****" } }, config, paths),
  ).toEqual({ id: "b", auth: { user: "v", token: "secret" } });
  expect(withSecrets({ id: "b" }, config, paths)).toEqual({ id: "b" });
  expect(withSecrets({ auth: null }, config, paths)).toEqual({ auth: null });
  expect(withSecrets(undefined, config, paths)).toBeUndefined();
  expect(withSecrets({ auth: { token: "****" } }, { id: "a" }, paths)).toEqual({
    auth: {},
  });
});

it("fails if an update would leave out a secret of the config", () => {
  expect(checkedSecrets(config, ["auth.token"])).toBe(config);
  expect(checkedSecrets({ auth: {} }, ["auth.token"])).toEqual({ auth: {} });
  expect(checkedSecrets(undefined, ["auth.token"])).toBeUndefined();
  expect(() =>
    checkedSecrets({ auth: { token: undefined } }, ["auth.token"]),
  ).toThrow("needs the value of auth.token");
  expect(() =>
    checkedSecrets({ headers: { a: "1", b: undefined } }, ["headers"]),
  ).toThrow("needs the value of headers");
});
