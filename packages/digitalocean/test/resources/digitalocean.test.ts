import { hideSensitive, ResourceNotFoundError } from "@notation/resource";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apps,
  certificates,
  databases,
  droplets,
  kubernetes,
  monitoring,
  networking,
  uptime,
  volumes,
} from "src/resources";

type Sent = { call: string; body: any };
let sent: Sent[];
let answer: (call: string) => Response;

beforeEach(() => {
  sent = [];
  vi.stubEnv("DIGITALOCEAN_TOKEN", "token");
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

const isMissing = (read: Promise<unknown>) =>
  read.then(
    () => false,
    (error) => ResourceNotFoundError.is(error),
  );

it("takes only a 404 for a missing resource", async () => {
  const check = new uptime.Check("check:web", { config: {} as never });
  const read = () => isMissing(check.read!({ CheckId: "c" } as never));
  answer = () => Response.json({ id: "not_found" }, { status: 404 });
  await expect(read()).resolves.toBe(true);
  answer = () => Response.json({ id: "forbidden" }, { status: 403 });
  await expect(read()).resolves.toBe(false);
});

describe("Cluster", () => {
  const config = {
    ClusterName: "main",
    Engine: "pg" as const,
    Region: "ams3",
    Size: "db-s-1vcpu-1gb",
    NumNodes: 1,
  };
  const cluster = new databases.Cluster("cluster:main", { config });
  const database = (connection: object) => ({
    database: {
      id: "db",
      status: "online",
      connection,
      private_connection: { uri: "private-uri", password: "pw" },
    },
  });

  it("returns the passwords only as credentials", async () => {
    const connection = { uri: "secret-uri", password: "pw", host: "h" };
    answer = () => Response.json(database(connection));
    await expect(cluster.create(config)).resolves.toEqual({
      ClusterId: "db",
      ConnectionUri: "secret-uri",
      ConnectionPassword: "pw",
      PrivateConnectionUri: "private-uri",
      PrivateConnectionPassword: "pw",
    });
    const read = await cluster.read!({ ClusterId: "db" });
    expect(JSON.stringify(read)).not.toMatch(/secret-uri|private-uri|pw/);
  });

  it("keeps the cluster's ID if the token can't see the passwords", async () => {
    answer = () => Response.json(database({ host: "h" }));
    await expect(cluster.create(config)).resolves.toMatchObject({
      ClusterId: "db",
      ConnectionPassword: undefined,
    });
  });
});

it("refuses to replace a Droplet", () => {
  const params = {
    DropletName: "web",
    Size: "s-1vcpu-1gb",
    Image: "ubuntu-24-04-x64",
  };
  const droplet = new droplets.Droplet("droplet:web", { config: params });
  const next = { ...params, Size: "s-2vcpu-4gb" };
  expect(
    droplets.Droplet.rejectChange!(params as never, next as never, {
      replace: true,
    }),
  ).toBeTruthy();
});

it("grows a volume without touching its tags", async () => {
  const config = {
    VolumeName: "data",
    SizeGigabytes: 20,
    Region: "ams3" as const,
  };
  const volume = new volumes.Volume("volume:data", { config });
  answer = () => Response.json({ action: {} });
  await volume.update!(
    { VolumeId: "v" } as never,
    { SizeGigabytes: 20 } as never,
    config as never,
    {} as never,
    undefined as never,
  );
  const [resize] = sent.filter(({ call }) => call.startsWith("POST"));
  expect(resize).toEqual({
    call: "POST /v2/volumes/v/actions",
    body: { type: "resize", size_gigabytes: 20, region: "ams3" },
  });
});

it("returns the address of a load balancer", async () => {
  const balancer = new networking.LoadBalancer("lb:web", {
    config: {} as never,
  });
  answer = () =>
    Response.json({
      load_balancer: { id: "lb", status: "active", ip: "192.0.2.1" },
    });
  await expect(
    balancer.read!({ LoadBalancerId: "lb" } as never),
  ).resolves.toMatchObject({ Ip: "192.0.2.1" });
});

it("names the setting that it refuses to change", () => {
  const messages = [
    droplets.Droplet.schema.Size,
    databases.Cluster.schema.Tags,
    volumes.Volume.schema.Region,
    networking.LoadBalancer.schema.Type,
  ].map((item) => (item as any).rejectReplace() as string);
  const settings = ["Size", "Tags", "Region", "Type"];
  settings.forEach((name, i) => expect(messages[i]).toContain(name));
});

it("only takes certificates that DigitalOcean doesn't renew", () => {
  const { Type } = certificates.Certificate.schema;
  expect(v.safeParse(Type.value as never, "custom").success).toBe(true);
  expect(v.safeParse(Type.value as never, "lets_encrypt").success).toBe(false);
});

it("leaves out the values that DigitalOcean adds by itself", async () => {
  const pool = new kubernetes.NodePool("pool:web", { config: {} as never });
  answer = () =>
    Response.json({
      node_pool: {
        id: "p",
        count: 3,
        tags: ["k8s", "k8s:c", "k8s-worker", "web"],
        nodes: [{ status: { state: "running" } }],
      },
    });
  const nodes = await pool.read!({ NodePoolId: "p", ClusterId: "c" } as never);
  expect(nodes).toMatchObject({ Count: 3 });
  expect(nodes).not.toHaveProperty("Tags");

  const firewall = new networking.Firewall("firewall:web", {
    config: {} as never,
  });
  const rule = { protocol: "tcp", ports: "443", action: "allow" };
  answer = () =>
    Response.json({
      firewall: { id: "f", status: "succeeded", inbound_rules: [rule] },
    });
  await expect(
    firewall.read!({ FirewallId: "f" } as never),
  ).resolves.not.toHaveProperty("InboundRules");
});

it("doesn't send Droplet IDs to a load balancer that uses a tag", async () => {
  const config = {
    LoadBalancerName: "web",
    Tag: "web",
    ForwardingRules: [
      {
        entry_protocol: "http" as const,
        entry_port: 80,
        target_protocol: "http" as const,
        target_port: 80,
      },
    ],
  };
  const balancer = new networking.LoadBalancer("lb:web", {
    config: config as never,
  });
  const found = { id: "lb", status: "active", tag: "web", droplet_ids: [1, 2] };
  answer = () => Response.json({ load_balancer: found });
  // The update throws to make deploy wait until the change is ready.
  await expect(
    balancer.update!(
      { LoadBalancerId: "lb" } as never,
      { LoadBalancerName: "web" } as never,
      config as never,
      {} as never,
      undefined as never,
    ),
  ).rejects.toThrow("Waiting for the service");
  const update = sent.find(({ call }) => call.startsWith("PUT"))!;
  expect(update.body.tag).toBe("web");
  expect(update.body).not.toHaveProperty("droplet_ids");
});

it.each([
  [
    "an app's variables",
    apps.App,
    {
      Spec: {
        name: "web",
        services: [{ name: "web", envs: [{ key: "KEY", value: "s3cret" }] }],
      },
    },
  ],
  [
    "the Slack address of an alert",
    monitoring.AlertPolicy,
    { Alerts: { email: ["web"], slack: [{ channel: "web", url: "s3cret" }] } },
  ],
  [
    "the user data of an autoscale pool",
    droplets.AutoscalePool,
    { DropletTemplate: { image: "web", user_data: "s3cret" } },
  ],
])("hides %s", (_name, { schema }, params) => {
  const hidden = hideSensitive({ qualifiedId: "a", schema }, params as object);
  expect(JSON.stringify(hidden)).not.toContain("s3cret");
  expect(JSON.stringify(hidden)).toContain("web");
});
