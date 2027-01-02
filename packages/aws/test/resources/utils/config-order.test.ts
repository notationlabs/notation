import { expect, it } from "vitest";
import { inConfigOrder } from "src/resources/utils/config-order";

const subnets = (...ids: string[]) => ({
  Subnets: ids.map((SubnetIdentifier) => ({ SubnetIdentifier })),
});
const read = (live: object, config?: object) =>
  inConfigOrder(live, config, ["Subnets"]);

it("returns the same entries in the order of the config", () => {
  const config = subnets("a", "b", "c", "b");
  expect(read(subnets("b", "c", "b", "a"), config)).toEqual(config);
  expect(read({ ...subnets("b", "a"), Name: "x" }, subnets("a", "b"))).toEqual({
    ...subnets("a", "b"),
    Name: "x",
  });
});

it.each([
  ["another entry", subnets("b", "c")],
  ["one more entry", subnets("b", "a", "c")],
  ["one entry less", subnets("b")],
  ["an entry twice", subnets("b", "a", "a")],
  ["a repeated entry in place of another", subnets("b", "b")],
  ["another value in an entry", { Subnets: [{ SubnetIdentifier: "b", x: 1 }] }],
  ["no list", { Subnets: undefined }],
])("returns %s as it was read", (_, live) => {
  expect(read(live, subnets("a", "b"))).toEqual(live);
});

it("returns the list as it was read if the config has no known list", () => {
  const live = subnets("b", "a");
  const unknown = { $unknown: "after-apply" };
  for (const config of [
    undefined,
    {},
    { Subnets: unknown },
    { Subnets: [{ SubnetIdentifier: "a" }, { SubnetIdentifier: unknown }] },
  ]) {
    expect(read(live, config)).toEqual(live);
  }
});

it("orders only the lists at the paths, also inside an object", () => {
  const live = { Vpc: { SubnetIds: ["b", "a"], Dns: ["2", "1"] } };
  const config = { Vpc: { SubnetIds: ["a", "b"], Dns: ["1", "2"] } };
  expect(inConfigOrder(live, config, ["Vpc.SubnetIds"])).toEqual({
    Vpc: { SubnetIds: ["a", "b"], Dns: ["2", "1"] },
  });
  expect(inConfigOrder({ Vpc: null }, config, ["Vpc.SubnetIds"])).toEqual({
    Vpc: null,
  });
});
