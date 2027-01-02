/** @module-tag cost */
import { OpenSearchDomain } from "src/resources/opensearch";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./open-search-domain.example";

describeE2e("OpenSearchDomain", () => {
  testLifecycle(OpenSearchDomain, runPrefix, example);
});
