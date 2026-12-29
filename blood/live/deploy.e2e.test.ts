import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, inject, test } from "vitest";
import { prepareInventory } from "../test/helpers/project";
import type { Scenario } from "./account";
import { cases } from "./cases";
import { Run } from "./run";

async function live(scenario: Scenario) {
  const aws = scenario === "sqs";
  const prefix = "ne2e-" + randomBytes(6).toString("hex");
  const root = join(
    import.meta.dirname,
    "../../packages",
    aws ? "aws" : "cloudflare",
    "tmp",
  );
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, prefix + "-"));
  console.log(`${scenario} ${prefix} in ${dir}`);
  await prepareInventory(dir);
  const home = await mkdtemp(join(tmpdir(), prefix + "-"));
  // The setup has already compiled the app. This "compiler" hands it over.
  for (const name of ["blood", "inventory"]) {
    await symlink(
      join(import.meta.dirname, "../test/helpers/bin", name),
      join(home, name),
    );
  }
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: home + ":" + process.env.PATH,
    FIXTURE_PROGRAM: inject("fixture"),
    CURL_BIN: inject("curl"),
    NOTATION_TYPESCRIPT_CLI: inject("typescriptCli"),
    AWS_EC2_METADATA_DISABLED: "true",
  };
  if (aws) {
    for (const key of [
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_REGION",
    ]) {
      if (!process.env[key]) throw new Error("The AWS test requires " + key);
      env[key] = process.env[key];
    }
    // The inventory fixture initialises both providers before reading the edits.
    env.CLOUDFLARE_ACCOUNT_ID = "unused";
    env.AWS_SESSION_TOKEN = process.env.AWS_SESSION_TOKEN;
  } else {
    env.CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
    env.CLOUDFLARE_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;
    if (scenario === "coordinator") env.STATE_TOKEN = randomUUID();
  }
  const run = new Run(scenario, prefix, dir, env);
  try {
    await run.test(cases[scenario]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  await rm(dir, { recursive: true });
}

describe.skipIf(process.env.NOTATION_BLOOD_E2E !== "live")("Blood CLI", () => {
  describe.skipIf(
    !process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_API_TOKEN,
  )("Cloudflare", () => {
    test("secrets and a lost upload reply", () => live("secrets"));
    test("pipeline with D1, queue consumer and workflow", () =>
      live("pipeline"));
    test("coordinator install, upgrade and takeover", { tags: ["slow"] }, () =>
      live("coordinator"),
    );
  });
  test("SQS dead letters across FIFO replacement", () => live("sqs"));
});
