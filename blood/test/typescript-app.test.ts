import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import { Orders, type Engine } from "./helpers/orders";

const decisions = (nodes: { id: string; decision: string }[]) =>
  Object.fromEntries(
    nodes
      .filter(({ decision }) => decision !== "noop")
      .map(({ id, decision }) => [
        id.replace(/^@acme\/billing:\w+:/, ""),
        decision,
      ]),
  );

describe.concurrent.each<Engine>(["blood", "typescript"])(
  "orders on %s",
  (engine) => {
    const other = engine === "blood" ? "typescript" : "blood";

    test("deploys, changes and destroys the app, and the other engine agrees", async () => {
      await using orders = await Orders.create();
      const { billing, project } = orders;

      const first = await orders.plan(engine);
      expect(first.every(({ decision }) => decision === "create")).toBe(true);
      await orders.ok(engine, "deploy");

      const records = project.records();
      const output = (id: string) =>
        records.find((r) => r.id.endsWith(`:${id}`))!.output;
      expect(records.map(({ id }) => id).sort()).toEqual(
        first.map(({ id }) => id).sort(),
      );
      expect(
        records.find(({ id }) => id.endsWith(":settings"))!.params.Value,
      ).toEqual({
        prices: output("store:prices").NamespaceId,
        receipts: output("store:receipts").NamespaceId,
      });
      expect(output("account").archive).toBe(
        output("store:receipts").NamespaceId,
      );
      const [worker] = [...project.cloud.workers.values()];
      expect([
        ...project.cloud.workerSecrets.get(worker!.version!.id)!.values(),
      ]).toEqual(["sk-billing"]);
      expect(output("subscription:team").planId).toBe(output("plan:team").id);
      expect(billing.items.size).toBe(13);
      expect(decisions(await orders.plan(engine))).toEqual({});
      expect(decisions(await orders.plan(other))).toEqual({});

      await orders.edit("apps/orders/infra/billing.ts", "seats: 5", "seats: 6");
      await orders.edit(
        "apps/orders/infra/billing.ts",
        '"partner"',
        '"reseller"',
      );
      const changed = {
        "plan:partner": "delete-orphan",
        "subscription:partner": "delete-orphan",
        "plan:reseller": "create",
        "subscription:reseller": "create",
        ...Object.fromEntries(
          ["free", "starter", "team", "business", "enterprise"].map((name) => [
            `subscription:${name}`,
            "update",
          ]),
        ),
      };
      expect(decisions(await orders.plan(engine))).toEqual(changed);
      expect(decisions(await orders.plan(other))).toEqual(changed);
      await orders.ok(engine, "deploy");
      expect(decisions(await orders.plan(other))).toEqual({});

      // A class of the app refuses the delete.
      await orders.edit("apps/orders/infra/billing.ts", '"enterprise", ', "");
      const before = [...billing.items.keys()];
      const refused = await orders.run(engine, ["deploy"]);
      expect(refused.code).toBe(2);
      expect(refused.stderr + refused.stdout).toContain(
        "Customers still use the enterprise plan",
      );
      expect([...billing.items.keys()]).toEqual(before);

      await orders.ok(engine, "destroy");
      expect(project.records()).toEqual([]);
      expect(billing.items.size).toBe(0);
      expect(project.cloud.inventory()).toEqual([]);
      expect(project.cloud.unknown).toEqual([]);
    });
  },
);

describe.concurrent.each<Engine>(["blood", "typescript"])(
  "classes of the app on %s",
  (engine) => {
    test("create and delete independent resources at the same time", async () => {
      await using orders = await Orders.create();
      const { billing } = orders;
      billing.delay = 1000;
      await orders.ok(engine, "deploy");
      expect(billing.peak).toBeGreaterThan(3);
      billing.reset();
      await orders.ok(engine, "destroy");
      expect(billing.peak).toBeGreaterThan(3);
      expect(billing.items.size).toBe(0);
    });

    test("see the planned output of a resource that they don't declare", async () => {
      await using orders = await Orders.create();
      const { billing } = orders;
      // Neither plan declares the other, so an engine can read them together.
      await orders.edit(
        "apps/orders/infra/billing.ts",
        "settings.dependOn(account);",
        `settings.dependOn(account);
const basic = new Plan("plan:basic", { config: { name: "basic", price: 1 } });
const Trial = Plan.requireDependencies().deriveParams(() => ({
  price: basic.output ? 0 : 1,
}));
new Trial("plan:trial", { config: { name: "trial" }, dependencies: {} });`,
      );
      await orders.ok(engine, "deploy");
      // The first deploy made both at once, so the output wasn't there yet.
      await orders.ok(engine, "deploy");
      expect(decisions(await orders.plan(engine))).toEqual({});

      await orders.edit(
        "apps/orders/infra/billing.ts",
        'name: "basic"',
        'name: "simple"',
      );
      billing.reset();
      billing.delay = 100;
      // The plan has no output for a resource that deploy will replace.
      expect(decisions(await orders.plan(engine))).toEqual({
        "plan:basic": "replace",
        "plan:trial": "update",
      });
      if (engine === "blood") expect(billing.peak).toBeGreaterThan(3);
    });
  },
);

describe.concurrent("AWS credentials that only the SDK finds", () => {
  const noKeys = {
    AWS_ACCESS_KEY_ID: undefined,
    AWS_SECRET_ACCESS_KEY: undefined,
  };

  test("reach the Blood engine, which renews them", async () => {
    await using orders = await Orders.create();
    let sessions = 0;
    // The address where a container finds the credentials of its role.
    const container = createServer((_request, response) => {
      sessions++;
      const AccessKeyId = `session-${sessions}`;
      const Expiration = new Date(Date.now() + 240_000).toISOString();
      response.end(
        JSON.stringify({
          AccessKeyId,
          SecretAccessKey: "secret-from-container",
          Token: "token-from-container",
          Expiration,
        }),
      );
    });
    await new Promise<void>((resolve) =>
      container.listen(0, "127.0.0.1", resolve),
    );
    const { port } = container.address() as AddressInfo;
    try {
      const env = {
        ...noKeys,
        AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://127.0.0.1:${port}/role`,
      };
      const { code, stdout, stderr } = await orders.run(
        "blood",
        ["deploy"],
        env,
      );
      expect(code, stderr).toBe(0);
      expect(stdout + stderr).not.toContain("from-container");
      expect(orders.project.cloud.sqs.size).toBe(1);
      // Blood asks again five minutes before the end of a session.
      expect(sessions).toBeGreaterThan(1);
    } finally {
      container.close();
    }
  });

  test("stop the Blood engine if there are none", async () => {
    await using orders = await Orders.create();
    const { code, stderr } = await orders.run("blood", ["deploy"], noKeys);
    expect(code).toBe(2);
    expect(stderr).toContain("No AWS credentials found");
  });
});

describe.concurrent("an error in the declarations", () => {
  test.each<Engine>(["blood", "typescript"])(
    "is the last thing that the command prints on %s",
    async (engine) => {
      await using orders = await Orders.create();
      const main = "apps/orders/infra/main.ts";
      await orders.edit(
        main,
        'import "./billing.ts";',
        'import "./billing.ts";\nif (Date.now()) throw new Error("No billing");',
      );
      for (const command of ["plan", "deploy"]) {
        const { code, stderr } = await orders.run(engine, [command]);
        expect(code).toBe(2);
        expect(stderr.trimEnd()).toMatch(
          /Error: No billing\n  Source: infra\/main\.ts:\d+:\d+(\n  Nothing was changed)?$/,
        );
      }
    },
  );

  test("still has a message if the app's process is killed", async () => {
    await using orders = await Orders.create();
    await orders.edit(
      "apps/orders/infra/main.ts",
      'import "./billing.ts";',
      'import "./billing.ts";\nprocess.kill(process.pid, "SIGKILL");',
    );
    const { code, stderr } = await orders.run("blood", ["plan"]);
    expect(code).toBe(2);
    expect(stderr).toContain(
      "node_modules/.bin/notation ended without a reply",
    );
  });
});

describe.concurrent("a class that changes a built-in type", () => {
  const custom = `class Mail extends queues.Queue {
  get rejectChange() {
    return () => "Mail is never renamed";
  }
}
export const mail = new Mail(`;

  test("stops the Blood engine before it changes or reads anything", async () => {
    await using orders = await Orders.create();
    const { billing, project } = orders;
    await orders.edit(
      "apps/orders/infra/messages.ts",
      "export const mail = new queues.Queue(",
      custom,
    );
    await orders.ok("typescript", "deploy");
    await orders.edit(
      "apps/orders/infra/messages.ts",
      "orders-mail",
      "orders-post",
    );
    const records = project.records();
    project.cloud.resetRequests();
    billing.reset();

    for (const command of ["plan", "deploy", "destroy"]) {
      const { code, stderr } = await orders.run("blood", [command]);
      expect(code).toBe(2);
      expect(stderr).toContain(
        "mail: the class Mail changes rejectChange of the built-in type cloudflare/queues/Queue",
      );
      expect(stderr).toContain("messages.ts:");
      expect(stderr).toContain("--engine typescript");
    }
    expect(project.records()).toEqual(records);
    expect(project.cloud.requests).toEqual([]);
    expect(billing.requests).toEqual([]);

    // The way out that the message gives.
    const kept = await orders.run("typescript", ["deploy"]);
    expect(kept.code).toBe(2);
    expect(kept.stderr + kept.stdout).toContain("Mail is never renamed");
  });

  test("stops the Blood engine for a class made with the same type", async () => {
    await using orders = await Orders.create();
    await orders.edit(
      "packages/billing/resources.js",
      'type: "acme/billing/Plan"',
      'type: "cloudflare/kv/KVNamespace"',
    );
    const { code, stderr } = await orders.run("blood", ["deploy"]);
    expect(code).toBe(2);
    expect(stderr).toContain(
      "plan:free has the type cloudflare/kv/KVNamespace, but doesn't extend the class in the installed package",
    );
    expect(orders.project.cloud.requests).toEqual([]);
  });

  test("stops a destroy after the class has left the code", async () => {
    await using orders = await Orders.create();
    const { project } = orders;
    await orders.ok("blood", "deploy");
    const mail = project.records().find(({ id }) => id.endsWith(":mail"))!;
    project.setState("notation/resource-state-v2", `orders%3Adev:${mail.id}`, {
      ...mail,
      provider: "@acme/billing/resources",
    });
    await orders.edit(
      "apps/orders/infra/main.ts",
      'import "./messages.ts";\n',
      "",
    );
    project.cloud.resetRequests();
    for (const command of ["plan", "deploy", "destroy"]) {
      const { code, stderr } = await orders.run("blood", [command]);
      expect(code).toBe(2);
      expect(stderr).toContain(
        "mail isn't in the code, and it was deployed with a class of @acme/billing/resources",
      );
    }
    expect(project.cloud.requests.filter(({ writes }) => writes)).toEqual([]);
  });
});
