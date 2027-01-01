import { WebAnalyticsSite } from "src/resources/web-analytics";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./web-analytics-site.example";

type Options = NonNullable<ConstructorParameters<typeof WebAnalyticsSite>[1]>;

describeE2e("WebAnalyticsSite", () => {
  // Every param is optional, so the config's type can't be inferred.
  testLifecycle<Options>(WebAnalyticsSite, runPrefix, example);
});
