import { GatewayList } from "src/resources/gateway";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./gateway-list.example";

describeE2e("GatewayList", () => {
  testLifecycle(GatewayList, runPrefix, example);
});
