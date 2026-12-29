import { expect, test } from "vitest";
import { Project } from "./helpers/project";

test.each(["/r2/buckets", "/queues", "/storage/kv/namespaces"])(
  "a killed writer cannot create an unnamed resource at %s",
  async (path) => {
    await using project = await Project.create();
    for (const body of ["", "{", "{}", "null"]) {
      const response = await fetch(project.cloud.url + path, {
        method: "POST",
        headers: { "x-fake-host": "api.cloudflare.com" },
        body,
      });
      expect(project.cloud.inventory(), JSON.stringify(body)).toEqual([]);
      expect(response.status).toBe(400);
    }
  },
);

test("SQS accepts a repeated create only with matching attributes", async () => {
  await using project = await Project.create();
  const create = (timeout: string) =>
    fetch(project.cloud.url, {
      method: "POST",
      headers: {
        "x-fake-host": "sqs.eu-west-2.amazonaws.com",
        "x-amz-target": "AmazonSQS.CreateQueue",
      },
      body: JSON.stringify({
        QueueName: "test",
        Attributes: { VisibilityTimeout: timeout },
      }),
    });
  const first = await create("60");
  expect(first.ok).toBe(true);
  const again = await create("60");
  expect(again.ok).toBe(true);
  expect(await again.json()).toEqual(await first.json());
  const changed = await create("30");
  expect(changed.status).toBe(400);
  expect(await changed.json()).toMatchObject({
    __type: "com.amazonaws.sqs#QueueNameExists",
  });
  expect(project.cloud.sqs.size).toBe(1);
});

test("the Workers API keeps older versions and only includes code on request", async () => {
  await using project = await Project.create();
  const app = "stateless stateless-worker";
  const versions = project.cloud.url + "/workers/workers/orders/versions";
  const read = async <T>(path: string) => {
    const response = await fetch(versions + path, {
      headers: { "x-fake-host": "api.cloudflare.com" },
    });
    expect(response.ok).toBe(true);
    return ((await response.json()) as { result: T }).result;
  };
  for (const value of ["first", "second"]) {
    await project.write(
      "api.mjs",
      `export default { fetch() { return new Response("${value}") } }`,
    );
    await project.deploy(app);
  }
  const list = await read<{ id: string }[]>("");
  expect(list).toHaveLength(2);
  const path = "/" + list[1].id;
  expect(await read(path)).not.toHaveProperty("modules");
  const { modules } = await read<{ modules: { content_base64: string }[] }>(
    path + "?include=modules",
  );
  expect(Buffer.from(modules[0].content_base64, "base64").toString()).toContain(
    "first",
  );
});

test("a consumer write echoes script_name while reads show the attached script", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  cloud.externalQueueWorkers.add("first");
  cloud.externalQueueWorkers.add("second");
  cloud.queues.set("jobs", { queue_name: "jobs", settings: {} });
  type Write = { consumer_id: string; script_name: string };
  type Attachment = { script: string };
  async function call<T>(method: string, path: string, script?: string) {
    const response = await fetch(cloud.url + "/queues/jobs/consumers" + path, {
      method,
      headers: { "x-fake-host": "api.cloudflare.com" },
      body: script && JSON.stringify({ type: "worker", script_name: script }),
    });
    expect(response.ok).toBe(true);
    return ((await response.json()) as { result: T }).result;
  }
  const created = await call<Write>("POST", "", "first");
  expect(created.script_name).toBe("first");
  const path = "/" + created.consumer_id;
  expect((await call<Write>("PUT", path, "second")).script_name).toBe("second");
  expect((await call<Attachment>("GET", path)).script).toBe("first");
  expect((await call<Attachment[]>("GET", ""))[0].script).toBe("first");
});
