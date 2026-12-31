import { FlagshipApp } from "src/resources/flagship";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./flagship-app.example";

describeE2e("FlagshipApp", () => {
  testLifecycle(FlagshipApp, runPrefix, example(runPrefix));
});
