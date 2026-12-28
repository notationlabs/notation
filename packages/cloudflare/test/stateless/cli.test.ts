import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const pkg = fileURLToPath(new URL("../../", import.meta.url));
// Rebuild the CLI and providers first. The child loads their package exports.
const cli = join(pkg, "node_modules/@notation/cli/dist/index.js");

it("deploys compiled infra from fresh processes using only the provider's data", () => {
  mkdirSync(join(pkg, "tmp"), { recursive: true });
  const cwd = mkdtempSync(join(pkg, "tmp/stateless-"));
  const run = (...flags: string[]) =>
    spawnSync(process.execPath, ["--import", "./mock.mjs", cli, ...flags], {
      cwd,
      timeout: 5000,
      encoding: "utf8",
      env: {
        ...process.env,
        CLOUDFLARE_ACCOUNT_ID: "acc",
        CLOUDFLARE_API_TOKEN: "mock",
      },
    });

  try {
    mkdirSync(join(cwd, "infra"));
    writeFileSync(join(cwd, "package.json"), `{"private":true}`);
    mkdirSync(join(cwd, "node_modules/@notation"), { recursive: true });
    symlinkSync(pkg, join(cwd, "node_modules/@notation/cloudflare"), "dir");
    writeFileSync(
      join(cwd, "notation.config.ts"),
      `import {defineConfig} from "@notation/core/config";
      export default defineConfig({app:"shop",defaultStage:"dev",entry:"infra/main.ts",state:false})`,
    );
    writeFileSync(
      join(cwd, "mock.mjs"),
      `
      import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
      const namespace = {id:"assigned",title:"shop-dev"};
      const ok = result => Response.json({success:true,result,errors:[]});
      globalThis.fetch = async (url, {method="GET",body}={}) => {
        const path = new URL(url).pathname;
        if (method !== "GET") appendFileSync("writes", method + " ");
        if (path.endsWith("/user/tokens/verify")) return ok({status:"active"});
        if (path.endsWith("/namespaces")) return ok([namespace]);
        if (path.endsWith("/assigned")) return ok(namespace);
        if (path.endsWith("/assigned/keys")) return Response.json({success:true,errors:[],result:[{name:"theme"}],result_info:{cursor:"",count:1}});
        if (path.endsWith("/assigned/values/theme")) {
          if (method === "PUT") {
            writeFileSync("value", await body.get("value").text());
            return ok({});
          }
          return new Response(readFileSync("value"));
        }
        throw new Error(path);
      };
    `,
    );
    writeFileSync(join(cwd, "value"), "dark");
    writeFileSync(
      join(cwd, "infra/main.ts"),
      `
      import {kv} from "@notation/cloudflare/stateless";
      import {deployment} from "@notation/core";
      const {app, stage} = deployment();
      const namespace = new kv.KVNamespace("config", {config:{Title:app+"-"+stage}});
      new kv.KVValue("theme", {config:{Key:"theme",Value:"light"},dependencies:{namespace}});
    `,
    );

    for (const decision of ["update", "noop"]) {
      const result = run("deploy", "--json");
      expect(result.status, result.stderr).toBe(0);
      const events = result.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(
        events
          .filter((e) => e.event === "reconciler.deploy.decision")
          .map((e) => [e.resourceId, e.decision]),
      ).toEqual([
        ["cloudflare:kv-namespace:config", "noop"],
        ["cloudflare:kv-value:theme", decision],
      ]);
      expect(existsSync(join(cwd, ".notation/workflows.db"))).toBe(false);
    }

    expect(readFileSync(join(cwd, "value"), "utf8")).toBe("light");
    expect(readFileSync(join(cwd, "writes"), "utf8")).toBe("PUT ");
    expect(run("deploy", "--no-drift-detection").stderr).toContain(
      "With state: false",
    );
    expect(run("viz").status).toBe(0);
    const configPath = join(cwd, "notation.config.ts");
    const config = readFileSync(configPath, "utf8");
    writeFileSync(configPath, config.replace("state:false", 'state:"sqlite"'));
    expect(run("deploy", "--no-compile").stderr).toContain(
      "config is stateless",
    );
    writeFileSync(configPath, config);
    const database = join(cwd, ".notation/workflows.db");
    mkdirSync(join(cwd, ".notation"), { recursive: true });
    writeFileSync(database, "existing state must be left alone");
    writeFileSync(join(cwd, "infra/main.ts"), "export {};");
    const empty = run("deploy", "--json");
    expect(empty.status, empty.stderr).toBe(0);
    const events = empty.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toMatchObject([
      { event: "reconciler.run.started", total: 0 },
      { event: "reconciler.run.finished", status: "ok", resources: [] },
    ]);
    writeFileSync(join(cwd, "infra/main.ts"), "invalid syntax");

    for (const command of ["destroy", "plan", "dashboard"]) {
      const result = run(command);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain("state: false");
    }

    expect(readFileSync(database, "utf8")).toBe(
      "existing state must be left alone",
    );
    expect(readFileSync(join(cwd, "writes"), "utf8")).toBe("PUT ");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20000);
