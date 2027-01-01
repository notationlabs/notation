import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InfrastructureTarget } from "src/resources/infrastructure-targets";
import { TunnelVirtualNetwork } from "src/resources/tunnels";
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

  const plan = (config: object) =>
    new InfrastructureTarget("target", { config: config as any }).planParams();
  const Ip = { ipv4: address("10.0.0.7") };

  it.each([
    [
      "a hostname target with Ip",
      { Hostname: "db.internal", TargetType: "hostname", Ip },
      "can't have Ip",
    ],
    [
      "a hostname target that is named by an IP address",
      { Hostname: "10.0.0.7", TargetType: "hostname" },
      "can't have an IP address",
    ],
    ["a target without a type or Ip", { Hostname: "db-1" }, "needs Ip"],
    [
      "an IP target without Ip",
      { Hostname: "db-1", TargetType: "ip" },
      "needs Ip",
    ],
    ["an IP target with an underscore", { Hostname: "db_1", Ip }, "underscore"],
    [
      "an IP target with a label of 254 characters",
      { Hostname: "a".repeat(254), Ip },
      "253 characters",
    ],
  ])("refuses to plan %s", async (_, config, error) => {
    await expect(plan(config)).rejects.toThrow(error);
  });

  it.each([
    [
      "an IP target with a label of 253 characters",
      { Hostname: "a".repeat(253), Ip },
    ],
    [
      "a hostname target with an underscore and 255 characters",
      { Hostname: "_".repeat(255), TargetType: "hostname" },
    ],
  ])("plans %s", async (_, config) => {
    expect(await plan(config)).toMatchObject({ ...config, AccountId: "acc" });
  });

  it("checks a target whose network isn't known yet, and keeps its other params known", async () => {
    const network = new TunnelVirtualNetwork("network", {
      config: { VirtualNetworkName: "office", Comment: "" },
    });
    const virtual_network_id = network.outputRef("VirtualNetworkId");
    const config = {
      Hostname: "db-1",
      Ip: { ipv4: { ip_addr: "10.0.0.7", virtual_network_id } },
    };

    expect(await plan(config)).toMatchObject({
      AccountId: "acc",
      Hostname: "db-1",
    });
    await expect(plan({ ...config, TargetType: "hostname" })).rejects.toThrow(
      "can't have Ip",
    );
  });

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
