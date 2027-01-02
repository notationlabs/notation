import { expect, it } from "vitest";
import { withoutFilledIn } from "src/resources/utils/only-configured";

it("leaves out only the members that the config doesn't have", () => {
  const read = { Auth: [{ Scheme: "SECRETS", Type: "MD5" }], Port: 1 };
  const clean = (config?: object) => withoutFilledIn(read, config, ["Auth"]);
  expect(clean({ Auth: [{ Scheme: "NONE" }] })).toEqual({
    Auth: [{ Scheme: "SECRETS" }],
    Port: 1,
  });
  expect(clean({ Auth: [{ Scheme: "NONE", Type: "SCRAM" }] })).toEqual(read);
  // Another number of entries is a change, whatever is in them.
  expect(clean({ Auth: [] })).toEqual(read);
  expect(clean()).toEqual(read);
});
