import { Table } from "src/resources/dynamodb";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { describeE2e, runPrefix } from "../e2e";
import { example } from "./table.example";

describeE2e("Table", () => {
  testLifecycle(Table, runPrefix, example);
});
