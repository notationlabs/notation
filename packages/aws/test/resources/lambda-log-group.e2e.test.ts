import { afterAll, expect, it } from "vitest";
import { matchError } from "@notation/blueprints-core";
import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
} from "@notation/resource";
import { LambdaLogGroup } from "src/resources/lambda/lambda-log-group";
import { clients, describeE2e, runPrefix } from "../e2e";

// Calls the log group's operations directly, so that the test touches only
// the one log group that it creates.
describeE2e("LambdaLogGroup", () => {
  const logGroup = new LambdaLogGroup("log-group-e2e");
  const key = { logGroupName: `/aws/lambda/${runPrefix}-log-group` };

  afterAll(async () => {
    try {
      await clients.logs.deleteLogGroup(key);
    } catch (error) {
      const known = matchError(error, clients.logs.deleteLogGroup);
      if (known?.kind !== "not found") throw error;
    }
  });

  it("creates a log group with an empty map of tags, and reads its retention", async () => {
    await logGroup.create({ ...key, tags: {}, retentionInDays: 7 });

    await expect(logGroup.read!(key)).resolves.toEqual({
      ...key,
      retentionInDays: 7,
    });
  });

  it("reports a log group that already exists", async () => {
    await expect(logGroup.create(key)).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("updates the retention", async () => {
    await logGroup.update!(
      key,
      { retentionInDays: 14 } as any,
      { ...key, retentionInDays: 14 },
      {} as any,
    );

    await expect(logGroup.read!(key)).resolves.toEqual({
      ...key,
      retentionInDays: 14,
    });
  });

  it("deletes the log group, and deletes one that is gone without an error", async () => {
    await logGroup.delete(key, {} as any);

    await expect(logGroup.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
    await expect(logGroup.delete(key, {} as any)).resolves.toBeUndefined();
  });
});
