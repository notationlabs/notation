import { expect, it } from "vitest";
import { storedIpRange } from "src/resources/access/ip-range";

// Each result is what Cloudflare returned for a policy with the address.
it.each([
  ["192.0.2.1", "192.0.2.1/32"],
  ["198.51.100.7/24", "198.51.100.0/24"],
  ["192.0.2.9/31", "192.0.2.8/31"],
  ["10.0.0.0/8", "10.0.0.0/8"],
  ["0.0.0.0/0", "0.0.0.0/0"],
  ["2001:DB8::/32", "2001:db8::/32"],
  ["2001:db8:0:0:0:0:0:1", "2001:db8::1/128"],
  ["2001:db8::ff/32", "2001:db8::/32"],
  ["::/0", "::/0"],
  ["::192.0.2.1", "::c000:201/128"],
  ["64:ff9b::192.0.2.1", "64:ff9b::c000:201/128"],
  ["2001:0:0:1:0:0:0:1", "2001:0:0:1::1/128"],
  ["2001:db8:0:1:1:1:1:1", "2001:db8:0:1:1:1:1:1/128"],
  ["1:0:0:2:0:0:3:4", "1::2:0:0:3:4/128"],
])("stores %s as %s", (text, stored) => {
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
