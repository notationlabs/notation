import { PagesProject } from "src/resources/pages/pages-project";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./pages-project.example";

describeE2e("PagesProject", () => {
  testLifecycle(PagesProject, runPrefix, example);
});
