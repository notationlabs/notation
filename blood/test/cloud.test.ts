import { expect, test } from "vitest";
import { Project } from "./helpers/project";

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
  const read = async (path: string) => {
    const response = await fetch(versions + path, {
      headers: { "x-fake-host": "api.cloudflare.com" },
    });
    expect(response.ok).toBe(true);
    return (await response.json()).result;
  };
  for (const value of ["first", "second"]) {
    await project.write(
      "api.mjs",
      `export default { fetch() { return new Response("${value}") } }`,
    );
    await project.deploy(app);
  }
  const list = await read("");
  expect(list).toHaveLength(2);
  const path = "/" + list[1].id;
  expect(await read(path)).not.toHaveProperty("modules");
  const { modules } = await read(path + "?include=modules");
  expect(Buffer.from(modules[0].content_base64, "base64").toString()).toContain(
    "first",
  );
});
