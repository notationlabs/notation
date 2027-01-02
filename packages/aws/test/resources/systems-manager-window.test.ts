import { afterEach, expect, it, vi } from "vitest";
import { systemsManagerClient } from "src/resources/ssm/client";
import {
  SystemsManagerMaintenanceWindow,
  SystemsManagerPatchBaseline,
} from "src/resources/ssm";

const answer = (method: string, output: object = {}) =>
  vi
    .spyOn(systemsManagerClient() as any, method)
    .mockImplementation(async () => output);

afterEach(() => {
  vi.restoreAllMocks();
});

it("keeps what someone else has set on a maintenance window", async () => {
  const config = {
    Name: "nightly",
    Schedule: "rate(1 day)",
    Duration: 3,
    Cutoff: 1,
    AllowUnassociatedTargets: false,
  };
  const window = new SystemsManagerMaintenanceWindow("window", { config });
  const EndDate = "2030-01-01T00:00:00Z";
  answer("getMaintenanceWindow", {
    ...config,
    EndDate,
    Description: "Old",
    ScheduleOffset: 0,
    Enabled: false,
  });
  const update = answer("updateMaintenanceWindow");
  const patch = { Duration: 3, Description: undefined };
  const key = { WindowId: "mw-1" };
  await window.update!(key, patch as never, config as never, {} as never);
  expect(update).toHaveBeenCalledWith({
    ...key,
    ...config,
    EndDate,
    Enabled: false,
    Replace: true,
  });
});

it.each([
  ["cron(0 3 ? * TUE#3 *)", 2],
  ["cron(0 3 ? * THUL *)", 2],
  ["cron(0 3 ? * 5L *)", 2],
  ["cron(0 3 L JUL ? *)", undefined],
  ["rate(7 days)", undefined],
  ["cron(0 3 * * ? *)", undefined],
])("with the schedule %s, sends back the offset %s", async (Schedule, sent) => {
  const config = {
    Name: "nightly",
    Schedule,
    Duration: 3,
    Cutoff: 1,
    AllowUnassociatedTargets: false,
  };
  const window = new SystemsManagerMaintenanceWindow("window", { config });
  answer("getMaintenanceWindow", { ...config, ScheduleOffset: 2 });
  const update = answer("updateMaintenanceWindow");
  const patch = { Schedule } as never;
  const key = { WindowId: "mw-1" };
  await window.update!(key, patch, config as never, {} as never);
  expect(update.mock.calls[0]![0]).toMatchObject({ ScheduleOffset: sent });
});

it("keeps what someone else has set on a patch baseline", async () => {
  const config = { Name: "linux", OperatingSystem: "UBUNTU" as const };
  const baseline = new SystemsManagerPatchBaseline("baseline", { config });
  answer("getPatchBaseline", { ...config, Description: "Theirs" });
  const update = answer("updatePatchBaseline");
  const key = { BaselineId: "pb-1" };
  const patch = { Name: "linux" } as never;
  await baseline.update!(key, patch, config as never, {} as never);
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ Description: "Theirs", Replace: true }),
  );
});
