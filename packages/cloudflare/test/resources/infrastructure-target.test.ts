import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfrastructureTarget } from "src/resources/infrastructure-targets";
import { mockFetch, ok } from "../mock-api";

const key = { AccountId: "acc", TargetId: "target" };
const address = (ip_addr: string) => ({ ip_addr, virtual_network_id: "net" });
const declare = (Ip: object, Hostname = "db-1") =>
  new InfrastructureTarget("target", { config: { Hostname, Ip } as any });

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("InfrastructureTarget", () => {
  it.each([
    ["no address", {}],
    ["no virtual network", { ipv4: { ip_addr: "10.0.0.7" } }],
    ["an IPv6 address in uppercase", { ipv6: address("FD00::7") }],
    ["a long IPv6 address", { ipv6: address("fd00:0:0:0:0:0:0:7") }],
    ["an IPv4-mapped address", { ipv6: address("::ffff:10.0.0.7") }],
    ["an IPv4-mapped address in hex", { ipv6: address("::ffff:a00:7") }],
  ])("refuses %s", (_, ip) => {
    expect(() => declare(ip)).toThrow("Invalid Ip");
  });

  it("accepts an address of each family", () => {
    declare({ ipv4: address("10.0.0.7"), ipv6: address("fd00::7") });
  });

  it.each(["Db-1", "*.internal", "db.internal."])(
    "refuses the hostname %s",
    (hostname) => {
      expect(() => declare({ ipv4: address("10.0.0.7") }, hostname)).toThrow(
        "Invalid Hostname",
      );
    },
  );

  it.each([
    ["absent", { ipv4: address("10.0.0.7") }],
    ["null", { ipv4: address("10.0.0.7"), ipv6: null }],
    [
      "without an address",
      { ipv4: address("10.0.0.7"), ipv6: { virtual_network_id: "net" } },
    ],
  ])("reads only the IPv4 address when ipv6 is %s", async (_, ip) => {
    mockFetch(() => ok({ id: "target", hostname: "db-1", ip, tags: {} }));

    expect(await declare({ ipv4: address("10.0.0.7") }).read(key)).toEqual({
      ...key,
      Hostname: "db-1",
      Ip: { ipv4: address("10.0.0.7") },
      Tags: {},
    });
  });

  it.each([undefined, null, {}])(
    "reads no Ip for a hostname target with the ip %j",
    async (ip) => {
      mockFetch(() => ok({ id: "target", hostname: "db.internal", ip }));
      const target = new InfrastructureTarget("target", {
        config: { Hostname: "db.internal", TargetType: "hostname" },
      });

      expect(await target.read(key)).toEqual({
        ...key,
        Hostname: "db.internal",
        Tags: {},
      });
    },
  );
});
