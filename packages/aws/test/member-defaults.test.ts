import { expect, it } from "vitest";
import { withoutDefaults } from "src/resources/utils/member-defaults";

it("leaves out a member that has its default and that the config leaves out", () => {
  const defaults = { "Cors.Expose": { Quantity: 0 }, "Cors.MaxAge": 5 };
  const clean = (Cors: object, config?: object) =>
    withoutDefaults({ Cors, Port: 1 }, config, defaults);
  const read = { Origin: "*", Expose: { Quantity: 0 }, MaxAge: 5 };
  expect(clean(read, { Cors: { Origin: "*" } })).toEqual({
    Cors: { Origin: "*" },
    Port: 1,
  });
  expect(clean(read, { Cors: { Origin: "*", MaxAge: 5 } })).toEqual({
    Cors: { Origin: "*", MaxAge: 5 },
    Port: 1,
  });
  // Someone else has set it, so deploy has to see it.
  expect(clean({ ...read, MaxAge: 6 }, { Cors: { Origin: "*" } })).toEqual({
    Cors: { Origin: "*", MaxAge: 6 },
    Port: 1,
  });
  expect(clean(read, {})).toEqual({ Cors: read, Port: 1 });
  expect(clean(read)).toEqual({ Cors: read, Port: 1 });
});

it("compares lists and maps entry by entry", () => {
  const defaults = { "Rules[].Priority": 1, "Rules[].Tags[].On": true };
  const clean = (Rules: unknown, config: unknown) =>
    withoutDefaults({ Rules }, { Rules: config }, defaults).Rules;
  const rule = { Id: "a", Priority: 1, Tags: { x: { On: true } } };
  expect(clean([rule], [{ Id: "a", Tags: { x: {} } }])).toEqual([
    { Id: "a", Tags: { x: {} } },
  ]);
  expect(clean({ a: rule }, { a: { Id: "a" } })).toEqual({
    a: { Id: "a", Tags: { x: { On: true } } },
  });
  // Another number of entries is a change, whatever is in them.
  expect(clean([rule, rule], [{ Id: "a" }])).toEqual([rule, rule]);
});
