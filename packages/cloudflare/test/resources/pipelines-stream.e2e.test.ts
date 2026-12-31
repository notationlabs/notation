/**
 * @module-tag paid
 */
import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type CloudflareStream = {
  id: string;
  name: string;
  endpoint?: string;
  jurisdiction: string;
  schema: { fields: object[] };
  http: {
    enabled: boolean;
    authentication: boolean;
    cors: { origins?: string[] };
  };
  worker_binding: { enabled: boolean };
};

const STREAMS = "/pipelines/v1/streams";

// A stream's name can't have a hyphen.
const prefix = runPrefix.replaceAll("-", "_");

/** The streams whose name starts with `prefix`, sorted by name. */
async function streamsOfRun(): Promise<CloudflareStream[]> {
  const response = await api<CloudflareStream[]>(
    "GET",
    `${STREAMS}?name=${prefix}&order_by=name&per_page=100`,
  );
  if (!response.success) {
    throw new Error(
      `Listing the streams failed: ${JSON.stringify(response.errors)}`,
    );
  }
  return response.result.filter(({ name }) => name.startsWith(prefix));
}

async function streamNamed(name: string): Promise<CloudflareStream> {
  const stream = (await streamsOfRun()).find((stream) => stream.name === name);
  if (!stream) throw new Error(`The account has no stream named ${name}`);
  return stream;
}

async function removeStream(id: string) {
  // Cloudflare answers the delete of a missing stream with success.
  expect((await api("DELETE", `${STREAMS}/${id}`)).errors).toEqual([]);
}

describeE2e("PipelinesStream", () => {
  const project = useProject();
  const names = {
    clicks: `${prefix}_clicks`,
    // The longest name that Cloudflare accepts, in mixed case.
    orders: `${prefix}_Orders_`.padEnd(128, "x"),
    theirs: `${prefix}_theirs`,
  };

  type Config = { StreamName: string } & Record<string, unknown>;

  function writeProject(streams: Record<string, Config>) {
    project.write(
      "infra/main.ts",
      `
      import { pipelines } from "@notation/cloudflare/resources";

      ${Object.entries(streams)
        .map(
          ([id, config]) =>
            `new pipelines.PipelinesStream("stream:${id}", { config: ${JSON.stringify(config)} });`,
        )
        .join("\n")}
      `,
    );
  }

  async function decisions(): Promise<Record<string, string>> {
    const { nodes } = await project.plan();
    return Object.fromEntries(
      nodes.map(({ id, decision }) => [id.split(":").at(-1), decision]),
    );
  }

  const clicks = { StreamName: names.clicks };
  const fields = [
    { name: "id", type: "string", required: true },
    { name: "at", type: "timestamp", unit: "second", required: false },
    { name: "total", type: "float64" },
    {
      name: "customer",
      type: "struct",
      fields: [{ name: "id", type: "int64", required: true }],
    },
    {
      name: "lines",
      type: "list",
      items: { type: "struct", fields: [{ name: "sku", type: "string" }] },
    },
  ];
  const orders = {
    StreamName: names.orders,
    Jurisdiction: "default",
    Schema: { fields },
    HttpAuthentication: true,
    // Cloudflare stores the origins as they are written.
    CorsOrigins: ["https://Shop.example.com:443", "http://localhost:3000", "*"],
    WorkerBindingEnabled: false,
  };
  const unchanged = { clicks: "noop", orders: "noop" };
  let clicksId: string;
  let ordersId: string;

  // Runs last, after the destroy and the other cleanups. It isn't part of the
  // check for leftovers in `useProject`, because the other e2e tests would then
  // need a token with a Pipelines permission.
  beforeAll(() => {
    project.onCleanup(async () => {
      const left = await streamsOfRun();
      if (left.length > 0) {
        throw new Error(
          `The run left these streams: ${left.map(({ name, id }) => `${name} (${id})`).join(", ")}`,
        );
      }
    });
  });

  it("creates a stream with Cloudflare's defaults, and one with each setting", async () => {
    writeProject({ clicks, orders });
    await project.notation("deploy");

    const created = await streamNamed(names.clicks);
    clicksId = created.id;
    expect(created).toMatchObject({
      endpoint: `https://${clicksId}.ingest.cloudflare.com`,
      jurisdiction: "default",
      schema: { fields: [{ name: "value", type: "json", required: true }] },
      http: { enabled: true, authentication: false, cors: {} },
      worker_binding: { enabled: true },
    });
    const createdOrders = await streamNamed(names.orders);
    ordersId = createdOrders.id;
    expect(createdOrders).toMatchObject({
      schema: { fields },
      http: {
        enabled: true,
        authentication: true,
        cors: { origins: orders.CorsOrigins },
      },
      worker_binding: { enabled: false },
    });
  });

  it("plans and changes nothing on the next deploy, also when the code sets the defaults", async () => {
    const before = await streamsOfRun();
    expect(await decisions()).toEqual(unchanged);

    writeProject({
      clicks: {
        ...clicks,
        Jurisdiction: "default",
        Schema: { fields: [{ name: "value", type: "json", required: true }] },
        HttpEnabled: true,
        HttpAuthentication: false,
        CorsOrigins: [],
        WorkerBindingEnabled: true,
      },
      orders,
    });
    expect(await decisions()).toEqual(unchanged);
    await project.notation("deploy");

    expect(await streamsOfRun()).toEqual(before);
  });

  it("changes the settings in place, and resets those that are removed from the code", async () => {
    const { StreamName, Schema } = orders;
    writeProject({
      clicks: { ...clicks, HttpEnabled: false },
      orders: { StreamName, Schema },
    });
    await project.notation("deploy");

    const changed = await streamNamed(names.clicks);
    expect(changed).toMatchObject({
      id: clicksId,
      http: { enabled: false, authentication: false, cors: {} },
      worker_binding: { enabled: true },
    });
    expect(changed.endpoint).toBeUndefined();
    expect(await streamNamed(names.orders)).toMatchObject({
      id: ordersId,
      schema: { fields },
      http: { enabled: true, authentication: false, cors: {} },
      worker_binding: { enabled: true },
    });
    expect(await decisions()).toEqual(unchanged);
  });

  it("refuses to change the name or the schema", async () => {
    writeProject({
      clicks: { ...clicks, StreamName: `${names.clicks}_2` },
      orders,
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      "Cloudflare can't change the name, jurisdiction or schema of a stream",
    );
    writeProject({
      clicks,
      orders: { ...orders, Schema: { fields: fields.slice(1) } },
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      "Cloudflare can't change the name, jurisdiction or schema of a stream",
    );

    expect((await streamsOfRun()).map(({ id }) => id).sort()).toEqual(
      [clicksId, ordersId].sort(),
    );
  });

  it("sets back settings that change outside notation, and creates a deleted stream again", async () => {
    writeProject({ clicks, orders });
    await project.notation("deploy");
    const changed = await api("PATCH", `${STREAMS}/${clicksId}`, {
      http: { enabled: true, authentication: true },
    });
    expect(changed.errors).toEqual([]);
    await removeStream(ordersId);
    expect(await decisions()).toEqual({
      clicks: "drift-update",
      orders: "drift-recreate",
    });

    await project.notation("deploy");

    expect(await streamNamed(names.clicks)).toMatchObject({
      id: clicksId,
      http: { enabled: true, authentication: false, cors: {} },
    });
    expect((await streamNamed(names.orders)).id).not.toBe(ordersId);
    expect(await decisions()).toEqual(unchanged);
  });

  it("doesn't take over a stream that has the name in another case", async () => {
    const theirs = await api<CloudflareStream>("POST", STREAMS, {
      name: names.theirs,
    });
    expect(theirs.errors).toEqual([]);
    const { id } = theirs.result;
    project.onCleanup(() => removeStream(id));

    writeProject({
      clicks,
      orders,
      theirs: { StreamName: names.theirs.toUpperCase() },
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      `already has a stream named ${names.theirs.toUpperCase()}`,
    );

    expect(await streamNamed(names.theirs)).toEqual(theirs.result);
  });

  it("deletes its own streams on destroy, and no other stream", async () => {
    await project.notation("destroy");

    expect((await streamsOfRun()).map(({ name }) => name)).toEqual([
      names.theirs,
    ]);
  });
});
