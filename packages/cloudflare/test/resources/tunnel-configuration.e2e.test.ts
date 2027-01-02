import { TunnelConfiguration } from "src/resources/tunnels/tunnel-configuration";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./tunnel-configuration.example";

describeE2e("TunnelConfiguration", () => {
  testLifecycle(TunnelConfiguration, runPrefix, example);
});
