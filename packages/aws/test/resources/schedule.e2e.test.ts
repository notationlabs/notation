import { Schedule } from "src/resources/scheduler/schedule";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./schedule.example";

describeE2e("Schedule", () => {
  testLifecycle(Schedule, runPrefix, example);
});
