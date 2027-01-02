import { rmSync } from "node:fs";
import { afterAll } from "vitest";
import { BucketNotificationConfiguration } from "src/resources/s3/bucket-notification-configuration";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import {
  directory,
  example,
} from "./bucket-notification-configuration.example";

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describeE2e("BucketNotificationConfiguration", () => {
  testLifecycle(BucketNotificationConfiguration, runPrefix, example);
});
