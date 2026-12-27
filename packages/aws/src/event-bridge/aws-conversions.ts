import type { Schedule } from "./schedule";

export function toAwsScheduleExpression(schedule: Schedule): string {
  if (schedule.type === "rate") {
    return `rate(${schedule.rate} ${schedule.unit})`;
  }
  if (schedule.type === "cron") {
    return `cron(${schedule.cronExpression})`;
  }
  // PutRule takes cron and rate. Fixing the day, month and year makes a
  // cron rule match a single UTC minute.
  const date = schedule.dateTime;
  const year = date.getUTCFullYear();
  if (!Number.isFinite(year) || year < 1970 || year > 2199) {
    throw new Error("once() needs a valid date between 1970 and 2199 UTC.");
  }
  if (date.getUTCSeconds() || date.getUTCMilliseconds()) {
    throw new Error(
      "once() needs a whole minute. Set seconds and milliseconds to zero.",
    );
  }
  return `cron(${date.getUTCMinutes()} ${date.getUTCHours()} ${date.getUTCDate()} ${date.getUTCMonth() + 1} ? ${year})`;
}
