import { afterEach, beforeEach, expect, it } from "vitest";
import { ScheduleGroup } from "src/resources/scheduler";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let groups: Set<string>;
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  groups = new Set();
  fake = fakeDeploys(
    sdkClient("scheduler", "SchedulerClient"),
    [ScheduleGroup],
    {
      GetScheduleGroup({ Name }) {
        if (!groups.has(Name)) {
          throw awsError(
            "ResourceNotFoundException",
            `Schedule group ${Name} does not exist.`,
            404,
          );
        }
        return { Name, Arn: `arn:group/${Name}`, State: "ACTIVE" };
      },
      ListTagsForResource: () => ({ Tags: [] }),
      CreateScheduleGroup: ({ Name }) => void groups.add(Name),
    },
  );
});
afterEach(() => fake.restore());

it("refuses another name, which would delete the schedules", async () => {
  const deploy = (Name: string) =>
    fake.deploy(() => new ScheduleGroup("reports", { config: { Name } }));
  await deploy("reports");
  fake.takeWrites();
  await expect(deploy("other")).rejects.toThrow("would delete its schedules");
  expect(fake.takeWrites()).toEqual([]);
});
