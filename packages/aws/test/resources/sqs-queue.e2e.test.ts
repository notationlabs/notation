import { afterAll, expect, it } from "vitest";
import { ResourceNotFoundError } from "@notation/resource";
import { Queue } from "src/resources/sqs/queue";
import { clients, describeE2e, runPrefix } from "../e2e";

// Calls the queue's operations directly, so that the test touches only the
// one queue that it creates, and deletes it by its URL.
describeE2e("SQS Queue", () => {
  const queue = new Queue("sqs-queue-e2e");
  const QueueName = `${runPrefix}-sqs-queue-e2e`;
  let QueueUrl: string | undefined;
  // For up to 60 seconds after an update or a delete, a read can return the
  // queue as it was, on a queue that was read before the change.
  const settled = { timeout: 75_000, interval: 1_000 };

  afterAll(async () => {
    if (!QueueUrl) return;
    try {
      await clients.sqs.deleteQueue({ QueueUrl });
    } catch {
      // The test deleted the queue already.
    }
  });

  it("creates a queue and reads its attributes", async () => {
    const key = await queue.create({ QueueName, VisibilityTimeout: 60 });
    QueueUrl = key.QueueUrl;

    expect(QueueUrl.endsWith(`/${QueueName}`)).toBe(true);
    await expect(queue.read!(key)).resolves.toMatchObject({
      QueueName,
      FifoQueue: false,
      VisibilityTimeout: 60,
      DelaySeconds: 0,
      RedrivePolicy: "",
      RedriveAllowPolicy: "",
    });
  });

  it("finds the queue by its name, and refuses to create it again", async () => {
    await expect(queue.find!({ QueueName })).resolves.toEqual({ QueueUrl });
    await expect(queue.create({ QueueName })).rejects.toThrow(
      `An SQS queue named ${QueueName} already exists`,
    );
  });

  it("updates an attribute, and resets a removed one to its default", async () => {
    const key = { QueueUrl: QueueUrl! };

    await queue.update!(
      key,
      {
        VisibilityTimeout: undefined,
        DelaySeconds: 5,
        // SQS refuses these on a standard queue, so the update must leave
        // them out. A patch can have them, although the queue never did.
        ContentBasedDeduplication: undefined,
        DeduplicationScope: undefined,
        FifoThroughputLimit: undefined,
      } as any,
      { QueueName, DelaySeconds: 5 },
      {} as any,
    );

    await expect
      .poll(() => queue.read!(key), settled)
      .toMatchObject({ VisibilityTimeout: 30, DelaySeconds: 5 });
  });

  it("deletes the queue, and deletes a queue that is gone without an error", async () => {
    const key = { QueueUrl: QueueUrl! };

    await queue.delete(key, {} as any);

    await expect
      .poll(
        () =>
          queue.read!(key).then(
            () => undefined,
            (error: unknown) => error,
          ),
        settled,
      )
      .toSatisfy(ResourceNotFoundError.is);
    await expect(queue.delete(key, {} as any)).resolves.toBeUndefined();
  });
});
