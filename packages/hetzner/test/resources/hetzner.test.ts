import { hideSensitive, ResourceNotFoundError } from "@notation/resource";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compute, dns, firewalls, networks, volumes } from "src/resources";

type Sent = { call: string; body: any };
let sent: Sent[];
let answer: (call: string) => Response;

beforeEach(() => {
  sent = [];
  vi.stubEnv("HCLOUD_TOKEN", "token");
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const text = await request.text();
      const call = `${request.method} ${new URL(request.url).pathname}`;
      sent.push({ call, body: text ? JSON.parse(text) : undefined });
      return answer(call);
    },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const failure = (code: string, status: number) =>
  Response.json({ error: { code, message: code } }, { status });

it("takes only not_found for a missing resource", async () => {
  const server = new compute.Server("server:web", { config: {} as never });
  const isMissing = () =>
    server.read!({ ServerId: 1 } as never).then(
      () => false,
      (error) => ResourceNotFoundError.is(error),
    );
  answer = () => failure("not_found", 404);
  await expect(isMissing()).resolves.toBe(true);
  answer = () => failure("forbidden", 403);
  await expect(isMissing()).resolves.toBe(false);
});

it("doesn't return the root password of a new server", async () => {
  const config = {
    ServerName: "web",
    ServerType: "cx23",
    Image: "ubuntu-24.04",
    SshKeys: ["admin"],
  };
  const server = new compute.Server("server:web", { config });
  answer = () => Response.json({ server: { id: 1 }, root_password: "s3cret" });
  const created = await server.create(config);
  expect(created).toEqual({ ServerId: 1 });
});

it("names the setting that it refuses to change", () => {
  for (const [item, name] of [
    [compute.Server.schema.Image, "Image"],
    [compute.Server.schema.Networks, "Networks"],
    [networks.Network.schema.Subnets, "Subnets"],
    [volumes.Volume.schema.Location, "Location"],
  ] as const) {
    expect((item as any).rejectReplace()).toContain(`can't change ${name}`);
  }
});

it("hides the key of a zone's primary nameserver, and never reads it", async () => {
  const PrimaryNameservers = [{ address: "192.0.2.1", tsig_key: "s3cret" }];
  const { schema } = dns.Zone;
  const hidden = hideSensitive(
    { qualifiedId: "zone:web", schema },
    { PrimaryNameservers },
  );
  expect(JSON.stringify(hidden)).not.toContain("s3cret");
  expect(JSON.stringify(hidden)).toContain("192.0.2.1");

  const zone = new dns.Zone("zone:web", { config: {} as never });
  answer = () =>
    Response.json({
      zone: { id: 1, status: "ok", primary_nameservers: PrimaryNameservers },
    });
  const read = await zone.read!({ ZoneId: 1 } as never);
  expect(JSON.stringify(read)).not.toContain("s3cret");
});

it("changes only the rules of a firewall", async () => {
  const rule = { direction: "in" as const, protocol: "icmp" as const };
  const config = { FirewallName: "web", Rules: [rule] };
  const firewall = new firewalls.Firewall("firewall:web", { config });
  answer = () => Response.json({ firewall: { id: 1 }, actions: [] });
  await firewall.update!(
    { FirewallId: 1 } as never,
    { Rules: [rule] } as never,
    config as never,
    {} as never,
    undefined as never,
  );
  expect(sent.filter(({ call }) => !call.startsWith("GET"))).toEqual([
    { call: "POST /v1/firewalls/1/actions/set_rules", body: { rules: [rule] } },
  ]);
});
