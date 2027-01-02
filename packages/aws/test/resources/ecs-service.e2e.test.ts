import { ECSService } from "src/resources/ecs/ecs-service";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./ecs-service.example";

describeE2e("ECSService", () => {
  testLifecycle(ECSService, runPrefix, example);
});
