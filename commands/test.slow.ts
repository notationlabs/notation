import { defineCommand } from "@pokit/core";
import { runSlowLocal } from "./_lib/slow";

// The slow end-to-end tests deploy to real accounts, so only
// `pok test slow e2e` runs them.
export const command = defineCommand({
  label: "Run the slow tests, except the end-to-end tests",
  run: () => runSlowLocal(),
});
