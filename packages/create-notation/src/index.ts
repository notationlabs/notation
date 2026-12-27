#!/usr/bin/env node
import { scaffoldApp } from "./scaffold";

const argv = process.argv.slice(2).filter((arg) => arg !== "--");
const names = argv.filter((arg) => arg !== "--blood" && arg !== "--workspace");
const usage = `Usage: create-notation [directory] [--blood] [--workspace]
  --blood       Create a Blood app and build its CLI and simulator
  --workspace   Install Notation from the enclosing pnpm workspace`;

if (argv.includes("--help") || argv.includes("-h")) {
  console.log(usage);
} else if (names.length > 1 || names[0]?.startsWith("-")) {
  console.error(usage);
  process.exitCode = 1;
} else {
  await scaffoldApp(names[0] ?? "notation-starter", {
    blood: argv.includes("--blood"),
    workspace: argv.includes("--workspace"),
  });
}
