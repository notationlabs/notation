import { expect, it } from "vitest";
import { hideSentBack } from "src/resources/utils/sent-back";

it("hides every text inside the value", () => {
  const value = [
    { name: "API_TOKEN", value: "s3cret-value" },
    { nested: { a: "other-value" } },
  ];
  const error = hideSentBack(
    new Error("Refused s3cret-value and other-value"),
    value,
  );
  expect(error.message).toContain("Refused");
  expect(error.message).not.toMatch(/s3cret-value|other-value/);
});

it.each([undefined, null, {}, { a: "" }, { a: 1 }])(
  "leaves an error alone for %j",
  (value) => {
    expect(hideSentBack(new Error("Refused"), value).message).toBe("Refused");
  },
);

it("hides a single line of a script", () => {
  const script = "#!/bin/sh\nexport TOKEN=s3cret-value\nfi";
  const error = new Error("Line 2 is wrong: export TOKEN=s3cret-value");
  expect(hideSentBack(error, script).message).not.toContain("s3cret-value");
});
