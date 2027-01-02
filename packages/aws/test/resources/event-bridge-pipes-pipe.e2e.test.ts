import { EventBridgePipesPipe } from "src/resources/pipes";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./event-bridge-pipes-pipe.example";

describeE2e("EventBridgePipesPipe", () => {
  testLifecycle(EventBridgePipesPipe, runPrefix, example, 300_000);
});
