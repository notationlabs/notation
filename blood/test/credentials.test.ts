import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { engines, using } from "./helpers/checks";
import { Project } from "./helpers/project";

const deploy = ["deploy", "--live", "--no-compile"];

test.each(engines)("1Password creation and shared item reads with %s", async (engine) => {
  await using project = await Project.create();
  const env = { OP_SAMPLE: "synthetic-credential" };
  const args = [...deploy, ...using(engine)];
  for (const app of ["stateless op-write", "stateless op-write", "op-read"]) {
    const result = await project.ok(args, { app, env });
    expect(JSON.stringify(result)).not.toContain(env.OP_SAMPLE);
  }
  const calls = await readFile(join(project.dir, "calls"), "utf8");
  expect(calls.match(/item create/g)).toHaveLength(1);
  expect(calls).not.toContain(env.OP_SAMPLE);
  const records = project.records();
  expect(records.map((r) => r.output.revision)).toEqual([
    "version:abc:1",
    "version:abc:1",
  ]);
  expect(JSON.stringify(records)).not.toContain(env.OP_SAMPLE);
});

test.each(engines)("Infisical reads, login caching and generation with %s", async (engine) => {
  await using project = await Project.create();
  const logins: string[] = [];
  let saved = "";
  let creates = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const send = (data: unknown) => res.end(JSON.stringify(data));
    let body = "";
    for await (const chunk of req) body += chunk;
    if (url.pathname === "/oidc" && req.headers.authorization === "Bearer oidc-request") {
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
    const expanded = url.searchParams.get("expandSecretReferences") === "true";
    const value = expanded && url.pathname.endsWith("/OTHER") ? "expanded" : saved;
    return send({ secret: { id: "id", version: 7, secretKey: "API", secretValue: value } });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = { INFISICAL_DOMAIN: origin, PATH: process.env.PATH };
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
      { INFISICAL_UNIVERSAL_AUTH_CLIENT_ID: "id", INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: "synthetic-client" },
      { INFISICAL_IDENTITY_ID: "id", ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/oidc`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: "oidc-request" },
    ]) {
      const result = await project.ok(args, { app: "inf", env: { ...env, ...auth } });
      const records = project.records();
      expect(records.map((r) => r.output.revision)).toEqual([
        expect.stringMatching(/^exec:/),
        "version:id:7",
      ]);
      for (const secret of [saved, "synthetic-jwt", "synthetic-client", "synthetic-access"]) {
        expect(JSON.stringify([result, records])).not.toContain(secret);
      }
    }
    expect(logins).toEqual(["synthetic-client", "synthetic-jwt"]);
  } finally {
    server.close();
  }
});
