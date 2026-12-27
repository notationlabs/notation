import { expect, it } from "vitest";
import { storedIpRange } from "src/resources/access/ip-range";
import { accessIpRanges } from "../fixtures/access-ip-ranges";

it.each(accessIpRanges)("stores %s as %s", (text, stored) => {
  expect(storedIpRange(text)).toBe(stored);
  expect(storedIpRange(stored)).toBe(stored);
});

it.each([
  "",
  "example.com",
  "192.0.2.01",
  "192.0.2.1/33",
  "192.0.2.0/255.255.255.0",
  "192.0.2.0 /24",
  " 192.0.2.1",
  "192.0.2.1/",
  "2001:db8::/129",
  "fe80::1%eth0",
])("refuses %j, which isn't an address", (text) => {
  expect(storedIpRange(text)).toBeUndefined();
});

it.each(["::ffff:192.0.2.1", "::FFFF:c000:201", "::ffff:0:0/96"])(
  "refuses %s, which Cloudflare stores as another range",
  (text) => {
    expect(storedIpRange(text)).toBeUndefined();
  },
);
