import { expect, it } from "vitest";
import { withOwnForm } from "src/resources/utils/own-form";

const html = (stored: string, config?: string) =>
  withOwnForm(
    { Notes: stored },
    config === undefined ? {} : { Notes: config },
    {
      Notes: "html",
    },
  ).Notes;

it("returns the text of the config that Cloudflare stored as HTML", () => {
  const text = `Don't "sell" <b> & co`;
  expect(html("Don&#39;t &#34;sell&#34; &lt;b&gt; &amp; co", text)).toBe(text);
  // Cloudflare stores a text unchanged that is already HTML.
  expect(html("A &amp; B", "A &amp; B")).toBe("A &amp; B");
});

it("returns what Cloudflare stored if the config has another text", () => {
  expect(html("A &amp; B", "A & C")).toBe("A &amp; B");
  expect(html("A &amp; B")).toBe("A &amp; B");
  // Each character is decoded once.
  expect(html("&amp;lt;", "<")).toBe("&amp;lt;");
});

it("ignores the case of a text inside a list", () => {
  const read = { Matchers: [{ type: "literal", value: "help@example.com" }] };
  const wanted = { Matchers: [{ type: "literal", value: "Help@example.com" }] };
  const forms = { Matchers: "lowercase" } as const;
  expect(withOwnForm(read, wanted, forms)).toEqual(wanted);
  const other = { Matchers: [{ type: "literal", value: "hi@example.com" }] };
  expect(withOwnForm(read, other, forms)).toEqual(read);
});
