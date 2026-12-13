import { defineCommand } from "@pokit/core";
import { runSlowLocal } from "./_lib/slow";

export const command = defineCommand({
  label: "Run the slow tests, except the end-to-end tests",
  run: () => runSlowLocal(),
});
