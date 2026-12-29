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
