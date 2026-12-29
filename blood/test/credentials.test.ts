import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { parseEnv } from "node:util";
import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { engines, using } from "./helpers/checks";
import { cloudflareError } from "./helpers/cloud";
import { Project, planNodes } from "./helpers/project";
import { during } from "./helpers/sleep";

const deploy = ["deploy", "--live", "--no-compile"];

test.each(engines)(
  "1Password creation and shared item reads with %s",
  async (engine) => {
    await using project = await Project.create();
    const env = {
      OP_SAMPLE: "synthetic-credential",
      ...(engine === "blood" && native),
    };
    const args = [...deploy, ...using(engine)];
    for (const app of ["stateless op-write", "stateless op-write"]) {
      const result = await project.ok(args, { app, env });
      expect(JSON.stringify(result)).not.toContain(env.OP_SAMPLE);
    }
    const calls = await readFile(join(project.dir, "calls"), "utf8");
    expect(calls.match(/item create/g)).toHaveLength(1);
    expect(calls).not.toContain(env.OP_SAMPLE);
    await writeFile(join(project.dir, "calls"), "");
    const read = await project.ok(args, { app: "op-read", env });
    expect(JSON.stringify(read)).not.toContain(env.OP_SAMPLE);
    const lookups = await readFile(join(project.dir, "calls"), "utf8");
    // Blood remembers the item from its review.
    expect(lookups.match(/item get/g)).toHaveLength(engine === "blood" ? 1 : 2);
    const records = project.records();
    expect(records.map((r) => r.output.revision)).toEqual([
      "version:abc:1",
      "version:abc:1",
    ]);
    expect(JSON.stringify(records)).not.toContain(env.OP_SAMPLE);
  },
);

test.each(engines)(
  "Infisical reads, login caching and generation with %s",
  async (engine) => {
    await using project = await Project.create();
    const logins: string[] = [];
    let saved = "";
    let creates = 0;
    let pinnedId = "id";
    const pinned: string[] = [];
    await project.write(
      "curl",
      `#!/bin/sh
echo "$@" >> curl.args
exec "${inject("curl")}" "$@"
`,
    );
    await chmod(join(project.dir, "curl"), 0o700);
    const server = createServer(async (req, res) => {
      const url = new URL(req.url!, "http://localhost");
      const send = (data: unknown) => res.end(JSON.stringify(data));
      let body = "";
      for await (const chunk of req) body += chunk;
      if (
        url.pathname === "/oidc" &&
        req.headers.authorization === "Bearer oidc-request"
      ) {
        return send({ value: "synthetic-jwt" });
      }
      if (url.pathname.endsWith("/login")) {
        const login = JSON.parse(body);
        logins.push(login.clientSecret ?? login.jwt);
        return send({ accessToken: "synthetic-access", expiresIn: 60 });
      }
      if (req.headers.authorization !== "Bearer synthetic-access") {
        res.statusCode = 403;
        return send({ message: "denied" });
      }
      if (req.method === "POST") {
        creates++;
        saved = JSON.parse(body).secretValue;
      }
      if (!saved) {
        res.statusCode = 404;
        return send({ message: "Secret not found" });
      }
      const expanded =
        url.searchParams.get("expandSecretReferences") === "true";
      const value =
        expanded && url.pathname.endsWith("/OTHER") ? "expanded" : saved;
      const version = url.searchParams.get("version");
      if (version) pinned.push(version);
      return send({
        secret: {
          id: version ? pinnedId : "id",
          version: 7,
          secretKey: "API",
          secretValue: value,
        },
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = {
      INFISICAL_DOMAIN: origin,
      PATH: `${project.dir}:${process.env.PATH}`,
      ...(engine === "blood" && native),
    };
    try {
      const args = [...deploy, ...using(engine)];
      for (let i = 0; i < 2; i++) {
        await project.ok(args, {
          app: "stateless inf",
          env: { ...env, INFISICAL_TOKEN: "synthetic-access" },
        });
      }
      expect(creates).toBe(1);
      expect(saved).toMatch(/^[a-zA-Z0-9_-]{32}$/);
      for (const auth of [
        {
          INFISICAL_UNIVERSAL_AUTH_CLIENT_ID: "id",
          INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: "synthetic-client",
        },
        {
          INFISICAL_IDENTITY_ID: "id",
          ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-request",
        },
      ]) {
        const result = await project.ok(args, {
          app: "inf",
          env: { ...env, ...auth },
        });
        const records = project.records();
        expect(records.map((r) => r.output.revision)).toEqual([
          expect.stringMatching(/^exec:/),
          "version:id:7",
        ]);
        for (const secret of [
          saved,
          "synthetic-jwt",
          "synthetic-client",
          "synthetic-access",
        ]) {
          expect(JSON.stringify([result, records])).not.toContain(secret);
        }
      }
      expect(logins).toEqual(["synthetic-client", "synthetic-jwt"]);
      execFileSync("git", ["init", "-q"], { cwd: project.dir });
      await project.write(".gitignore", ".env\n");
      const options = {
        app: "stateless inf copy",
        env: { ...env, INFISICAL_TOKEN: "synthetic-access" },
      };
      pinnedId = "replaced";
      const failure = await project.run(args, options);
      expect(failure.code).not.toBe(0);
      expect(JSON.stringify(failure)).not.toContain(saved);
      pinnedId = "id";
      await project.ok(args, options);
      expect(pinned).toEqual(["7", "7"]);
      expect(
        parseEnv(await readFile(join(project.dir, ".env"), "utf8")).COPY,
      ).toBe(saved);
      if (engine === "blood") {
        const argv = await readFile(join(project.dir, "curl.args"), "utf8");
        for (const secret of [
          saved,
          "synthetic-client",
          "synthetic-access",
          "synthetic-jwt",
          "oidc-request",
        ]) {
          expect(argv).not.toContain(secret);
        }
      }
    } finally {
      server.close();
    }
  },
);

const native = { NOTATION_TYPESCRIPT_CLI: "/no-node" };

async function diagnostic(
  project: Project,
  app: string,
  env: Record<string, string> = {},
) {
  const result = await project.run(deploy, { app, env: { ...native, ...env } });
  expect(result.code).not.toBe(0);
  return result.stderr + result.stdout;
}

test("local failures identify the source and explain how to supply the value", async () => {
  await using project = await Project.create();
  await project.write(
    "api.mjs",
    'export default {fetch(){return new Response("ok")}}',
  );
  const missingFile = await diagnostic(project, "tracked", {
    PAYMENT: "ok",
    NOTATION_TRACK_KEY: "fake",
  });
  expect(missingFile).toContain(
    "Resource 'std:dotenv:file' uses key 'TOKEN' in dotenv file '.env'.",
  );
  expect(missingFile).toContain("Add it to the file");
  const missingKey = await diagnostic(project, "bound", { PAYMENT: "ok" });
  expect(missingKey).toContain(
    "Resource 'std:env:payment' uses environment variable 'PAYMENT'.",
  );
  expect(missingKey).toContain("NOTATION_TRACK_KEY");
  expect(missingKey).toContain("Set the same private key");
  const empty = await diagnostic(project, "bound", {
    PAYMENT: "",
    NOTATION_TRACK_KEY: "fake",
  });
  expect(empty).toContain(
    "environment variable 'PAYMENT'. The value is empty.",
  );
  expect(empty).toContain("Set a nonempty value");
});

test("dotenv reports ignore rules and when a lock is safe to remove", async () => {
  await using project = await Project.create();
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  const app = "stateless writers";
  const env = { PAYMENT: "private-value" };
  const ignore = await diagnostic(project, app, env);
  expect(ignore).toContain("Git does not ignore '.env'");
  expect(ignore).toContain(".gitignore");
  await project.write(".gitignore", ".env\n");
  const lock = join(project.dir, ".env.notation-lock");
  await mkdir(lock);
  const message = await diagnostic(project, app, env);
  expect(message).toMatch(
    /Resource '(generated|sync)' uses key '(RANDOM|SYNC)' in dotenv file '.env'/,
  );
  expect(message).toContain(".env.notation-lock");
  expect(message).toContain("only after confirming that no deployment");
  expect(message).toContain("staged credentials");
  expect(message).not.toContain(env.PAYMENT);
  expect((await stat(lock)).isDirectory()).toBe(true);
});

test("1Password identifies missing and ambiguous fields without printing their values", async () => {
  await using project = await Project.create();
  const value = "fake-secret";
  for (const [count, advice] of [
    [0, "Check the section"],
    [2, "use the field ID"],
  ] as const) {
    await project.write(
      "item",
      JSON.stringify({
        id: "abc",
        version: 1,
        fields: Array.from({ length: count }, () => ({
          label: "credential",
          value,
        })),
      }),
    );
    const message = await diagnostic(project, "op-read", { OP_SAMPLE: value });
    expect(message).toContain(
      "Resource '1password:secret:primary' uses 1Password field 'op://test/api/credential'",
    );
    expect(message).toContain(advice);
    expect(message).not.toContain(value);
  }
});

test("Infisical failures name the key, folder and identity action without the response body", async () => {
  await using project = await Project.create();
  let status = 404;
  const server = createServer((_req, res) => {
    res.statusCode = status;
    res.end(
      status === 404
        ? JSON.stringify({ message: "Secret not found" })
        : "private-response-body",
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = {
    INFISICAL_DOMAIN: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    PATH: process.env.PATH!,
    INFISICAL_TOKEN: "private-access-token",
  };
  try {
    for (const [code, advice] of [
      [404, "create a shared secret"],
      [403, "Grant the identity"],
      [401, "Renew the access token"],
    ] as const) {
      status = code;
      const message = await diagnostic(project, "inf", env);
      expect(message).toContain(
        "Resource 'infisical:secret:token' uses key 'API' in Infisical project 'project', environment 'dev', folder '/web'",
      );
      expect(message).toContain(advice);
      expect(message).not.toMatch(/private-response-body|private-access-token/);
    }
  } finally {
    server.close();
  }
});

test("a slow 1Password item doesn't hold up the others", async () => {
  await using project = await Project.create();
  const env = { ...native, OP_SAMPLE: "synthetic-credential", OP_SLOW: "1" };
  await project.write(
    "item",
    JSON.stringify({
      id: "abc",
      version: 1,
      fields: [{ id: "credential", value: env.OP_SAMPLE }],
    }),
  );
  await using run = project.start(deploy, { app: "op-late", env });
  const times = () => readFile(join(project.dir, "times"), "utf8");
  try {
    await during(
      run,
      expect.poll(times, { timeout: 20_000 }).toContain("start\nstart\n"),
    );
  } finally {
    await project.write("release", "");
  }
  const result = await run.done;
  expect(result.code, result.stderr).toBe(0);
  expect(await times()).toMatch(/^start\nend\nstart\nstart\n/);
});

test("1Password errors omit command output", async () => {
  await using project = await Project.create();
  const env = { ...native, OP_SAMPLE: "private-error-output", OP_FAIL: "1" };
  const result = await project.run(deploy, { app: "op-read", env });
  expect(result.code).not.toBe(0);
  expect(JSON.stringify(result)).not.toContain(env.OP_SAMPLE);
  expect(
    (await project.run(deploy, { app: "stateless op-write", env })).code,
  ).not.toBe(0);
  expect(await readFile(join(project.dir, "calls"), "utf8")).not.toContain(
    "item create",
  );
});

test.each(engines)(
  "only the Worker write receives the credential with %s",
  async (engine) => {
    await using project = await Project.create();
    await project.write(
      "api.mjs",
      'export default {fetch(){return new Response("ok")}}',
    );
    for (const PAYMENT of ["initial-sample", "rotated-sample"]) {
      const options = {
        app: "bound",
        env: {
          PAYMENT,
          NOTATION_TRACK_KEY: "test-key",
          ...(engine === "blood" && native),
        },
      };
      const plan = await project.ok(
        ["plan", "--live", "--json", ...using(engine)],
        options,
      );
      const result = await project.ok([...deploy, ...using(engine)], options);
      const [worker] = project.cloud.workers.values();
      expect(worker.version!.bindings).toContainEqual({
        name: "PAYMENT",
        type: "secret_text",
        text: PAYMENT,
      });
      expect(JSON.stringify([plan, result, project.records()])).not.toContain(
        PAYMENT,
      );
    }
  },
);

test.each(engines)(
  "a Worker rejection hides raw and escaped credentials with %s",
  async (engine) => {
    await using project = await Project.create();
    await project.write(
      "api.mjs",
      'export default {fetch(){return new Response("ok")}}',
    );
    const PAYMENT = 'private-sample"\\\nvalue';
    const escaped = JSON.stringify(PAYMENT).slice(1, -1);
    const options = {
      app: "bound",
      env: {
        PAYMENT,
        NOTATION_TRACK_KEY: "test-key",
        ...(engine === "blood" && native),
      },
    };
    const args = [...deploy, ...using(engine)];
    for (const phase of ["create", "update"]) {
      if (phase === "update") {
        project.cloud.refuse = undefined;
        await project.ok(args, {
          ...options,
          env: { ...options.env, PAYMENT: "initial-secret" },
        });
      }
      project.cloud.refuse = ({ name }) =>
        name.endsWith("/versions")
          ? cloudflareError(
              400,
              10068,
              `rejected raw=${PAYMENT} escaped=${escaped}`,
            )
          : undefined;
      const result = await project.run(args, options);
      expect(result.code).not.toBe(0);
      const hidden = engine === "blood" ? "[redacted]" : "<hidden>";
      expect(result.stderr + result.stdout).toContain(
        `rejected raw=${hidden} escaped=${hidden}`,
      );
      expect(JSON.stringify([result, project.records()])).not.toContain(
        "private-sample",
      );
    }
  },
);

test.each(engines)(
  "a later Worker read cannot log a credential from an earlier write with %s",
  async (engine) => {
    await using project = await Project.create();
    await project.write(
      "api.mjs",
      'export default {fetch(){return new Response("ok")}}',
    );
    const PAYMENT = 'private-readback"\\\nvalue';
    const escaped = JSON.stringify(PAYMENT).slice(1, -1);
    let uploaded = false;
    project.cloud.refuse = ({ name, writes }) => {
      if (name.endsWith("/versions") && writes) {
        uploaded = true;
      }
      if (uploaded && !writes) {
        return cloudflareError(
          400,
          10068,
          `read failed raw=${PAYMENT} escaped=${escaped}`,
        );
      }
      return undefined;
    };
    const result = await project.run([...deploy, ...using(engine)], {
      app: "bound",
      env: {
        PAYMENT,
        NOTATION_TRACK_KEY: "test-key",
        ...(engine === "blood" && native),
      },
    });
    expect(result.code).not.toBe(0);
    const hidden = engine === "blood" ? "[redacted]" : "<hidden>";
    expect(result.stderr + result.stdout).toContain(
      `read failed raw=${hidden} escaped=${hidden}`,
    );
    expect(JSON.stringify([result, project.records()])).not.toContain(
      "private-readback",
    );
  },
);

test.each(engines)(
  "tracked sources survive a switch from %s",
  async (engine) => {
    await using project = await Project.create();
    const app = "tracked";
    const env = { PAYMENT: 'clé\n"🐈', NOTATION_TRACK_KEY: "sample-key" };
    const path = join(project.dir, ".env");
    await writeFile(path, 'TOKEN="a # token"\r\n');
    const other = engine === "typescript" ? "blood" : "typescript";
    for (const current of [engine, other] as const) {
      const result = await project.ok([...deploy, ...using(current)], {
        app,
        env: {
          ...env,
          ...(current === "blood" && { ...native, PATH: project.dir }),
        },
      });
      const records = project.records();
      const text = JSON.stringify([result, records]);
      expect(text).not.toContain("a # token");
      expect(text).not.toContain("clé");
      expect(text).not.toContain(env.NOTATION_TRACK_KEY);
      expect(records.map((r) => r.output.revision)).toEqual([
        expect.stringMatching(/^scrypt:/),
        "v1",
        expect.stringMatching(/^hmac:/),
      ]);
      const plan = await project.ok(
        ["plan", "--live", "--json", ...using(other)],
        { app, env },
      );
      expect(
        planNodes(plan.stdout).map((n: { decision: string }) => n.decision),
      ).toEqual(["noop", "noop", "noop"]);
    }
    const before = project.records();
    await writeFile(path, "TOKEN=rotated");
    await project.ok(deploy, { app, env: { ...native, ...env } });
    expect(project.records()[0].output.value).not.toEqual(
      before[0].output.value,
    );
    await project.ok(deploy, {
      app,
      env: { ...native, NOTATION_TRACK_KEY: env.NOTATION_TRACK_KEY },
    });
    expect(project.records()[2].output.value).toEqual(before[2].output.value);
  },
);

test.each(engines)("dotenv writes with %s", async (engine) => {
  await using project = await Project.create();
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  const app = "stateless writers";
  const path = join(project.dir, ".env");
  const args = [...deploy, ...using(engine)];
  const env = { PAYMENT: "initial # value", ...(engine === "blood" && native) };
  expect((await project.run(args, { app, env })).code).not.toBe(0);
  await writeFile(join(project.dir, ".gitignore"), ".env\n");
  const first = await project.ok(args, { app, env });
  const fields = parseEnv(await readFile(path, "utf8"));
  expect(fields.RANDOM).toMatch(/^[\w-]{43}$/);
  expect(fields.COPY).toBe(fields.RANDOM);
  expect(fields.SYNC).toBe(env.PAYMENT);
  expect(JSON.stringify(first)).not.toContain(fields.RANDOM);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  env.PAYMENT = "rotated";
  await project.ok(args, { app, env });
  expect(parseEnv(await readFile(path, "utf8"))).toEqual({
    ...fields,
    SYNC: "rotated",
  });
  await link(path, join(project.dir, "alias"));
  expect((await project.run(args, { app, env })).code).not.toBe(0);
});
test("stateless drivers can ask Blood to initialise a writer and copy a credential", async () => {
  await using project = await Project.create();
  execFileSync("git", ["init", "-q"], { cwd: project.dir });
  await writeFile(join(project.dir, ".gitignore"), ".env\n");
  const env = { PAYMENT: "sample-for-mixed" };
  const result = await project.ok(deploy, {
    app: "stateless writers mixed",
    env,
  });
  const values = parseEnv(await readFile(join(project.dir, ".env"), "utf8"));
  expect(values.RANDOM).toMatch(/^[\w-]{43}$/);
  expect(values.COPY).toEqual(values.RANDOM);
  expect(values.SYNC).toEqual(env.PAYMENT);
  expect(JSON.stringify(result)).not.toContain(env.PAYMENT);
});

test("local preview names the credential source and suggests a live plan", async () => {
  await using project = await Project.create();
  const result = await project.run(["plan"], { app: "op-read" });
  expect(result.code).toBe(2);
  expect(result.stderr).toMatch(
    /cannot read credential source '.+'. Run notation plan --live/,
  );
  expect(project.cloud.requests).toEqual([]);
});

test.each(engines)(
  "a catalog that refuses deletion gets the token rotated by %s",
  async (engine) => {
    await using project = await Project.create();
    const { cloud } = project;
    let stored: string | undefined;
    cloud.refuse = ({ name }, body) => {
      if (!name.includes("/basin-catalog/")) return;
      if (name.endsWith("/delete")) {
        return cloudflareError(
          409,
          10409,
          "WarehouseNotEmpty: Warehouse is not empty",
        );
      }
      if (name.endsWith("/enable")) {
        stored = JSON.parse(body.toString()).credential?.token;
      }
      if (!stored) return cloudflareError(404, 40401, "Warehouse not found");
      const result = {
        name: "photos",
        catalog_uri: "https://example.test",
        status: "active",
        credential_status: "present",
      };
      return { status: 200, body: JSON.stringify({ success: true, result }) };
    };
    const app = "catalog token";
    const other = engine === "blood" ? "typescript" : "blood";
    await project.deploy(app, ...using(other));
    const old = stored;
    expect(old).toBeTruthy();
    const plan = await project.plan(
      app,
      "--replace",
      "cloudflare:r2-catalog:catalog",
      ...using(engine),
    );
    const hash = plan.find(({ id }) => id.endsWith(":catalog"))!.instanceHash;
    const result = await project.run(
      [
        ...deploy,
        "--yes",
        "--replace",
        "cloudflare:r2-catalog:catalog@" + hash,
        ...using(engine),
      ],
      { app },
    );
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr + result.stdout).toMatch(/tables|namespaces/);
    expect(stored).not.toBe(old);
    expect(stored).toBe([...cloud.tokens.values()][0]!.value);
    cloud.resetRequests();
    await project.deploy(app, ...using(other), "--no-drift-detection");
    expect(cloud.writes).toEqual([]);
  },
);

test.each(
  engines.flatMap((engine) =>
    ["cloudflare:r2-catalog:catalog", "cloudflare:r2-bucket:photos"].map(
      (target) => ({ engine, target }),
    ),
  ),
)(
  "an unavailable token stops $engine before deleting a catalog to replace $target",
  async ({ engine, target }) => {
    await using project = await Project.create();
    let present = false;
    project.cloud.refuse = ({ name }) => {
      if (!name.includes("/basin-catalog/")) return;
      if (name.endsWith("/enable")) present = true;
      if (name.endsWith("/delete")) present = false;
      if (!present && name.startsWith("GET")) {
        return cloudflareError(404, 40401, "Warehouse not found");
      }
      const result = {
        name: "photos",
        catalog_uri: "https://example.test",
        status: "active",
        credential_status: "present",
      };
      return { status: 200, body: JSON.stringify({ success: true, result }) };
    };
    const app = "catalog";
    const env = { NOTATION_TRACK_KEY: "test-key", PAYMENT: "synthetic" };
    const other = engine === "blood" ? "typescript" : "blood";
    await project.ok([...deploy, ...using(other)], { app, env });
    expect(present).toBe(true);
    const flags = [
      ...using(engine),
      ...(target.endsWith(":photos")
        ? ["--override-loss-protection", target]
        : []),
    ];
    const preview = ["plan", "--live", "--json", "--replace", target, ...flags];
    const plan = await project.ok(preview, { app, env });
    const nodes = planNodes(plan.stdout);
    const { instanceHash } = nodes.find(({ id }) => id === target)!;
    project.cloud.resetRequests();
    const before = project.records();
    const missing = { app, env: { ...env, PAYMENT: undefined } };
    const failure = await project.run(preview, missing);
    const result = await project.run(
      [...deploy, "--yes", "--replace", target + "@" + instanceHash, ...flags],
      missing,
    );
    expect(project.cloud.writes).toEqual([]);
    expect(present).toBe(true);
    expect(project.records()).toEqual(before);
    for (const attempt of [failure, result]) {
      expect(attempt.code).toBe(2);
      expect(attempt.stderr).toMatch(/catalog.*payment/i);
      expect(attempt.stderr).not.toContain(env.NOTATION_TRACK_KEY);
    }
  },
);
