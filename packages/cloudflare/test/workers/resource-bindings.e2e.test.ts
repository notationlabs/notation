import { beforeAll, expect, it } from "vitest";
import { describeE2e, poll, queuesWithPrefix, useProject } from "../e2e";

describeE2e(
  "$worker bindings to a D1 database, a queue, a Vectorize index and an Artifacts namespace",
  () => {
    const project = useProject();
    const names = {
      database: `${project.scope}orders`,
      queue: `${project.scope}events`,
      renamed: `${project.scope}renamed`,
      index: `${project.scope}products`,
      namespace: `${project.scope}agents`,
    };
    let url: string;

    // The Worker sends to the queue in "/send" and also consumes it, and its
    // consumer writes each message to the database. "/rows" returns the messages
    // in the database, and "/check" calls the other two bindings.
    const writeWorker = ({ queue }: { queue: boolean }) =>
      project.write(
        "runtime/api.ts",
        `
      import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
      import { agents, ${queue ? "events," : ""} orders, products } from "../infra/main";

      export const worker = $worker({
        id: "api",
        compatibilityDate: "2026-10-12",
        bindings: () => ({
          DB: orders,
          ${queue ? "EVENTS: events," : ""}
          PRODUCTS: products,
          AGENTS: agents,
        }),
      });

      export default {
        async fetch(request, env) {
          const url = new URL(request.url);
          await env.DB.exec("CREATE TABLE IF NOT EXISTS events (body TEXT)");
          ${
            queue
              ? `if (url.pathname === "/send") {
            await env.EVENTS.send({ body: url.searchParams.get("body") });
            return new Response("sent");
          }`
              : ""
          }
          if (url.pathname === "/rows") {
            const { results } = await env.DB.prepare("SELECT body FROM events ORDER BY rowid").all<{ body: string }>();
            return Response.json(results.map((row) => row.body));
          }
          const index = await env.PRODUCTS.describe();
          const { repos } = await env.AGENTS.list();
          return Response.json({ dimensions: index.dimensions, repos: repos.length, bindings: Object.keys(env).sort() });
        },
        async queue(batch, env) {
          for (const message of batch.messages) {
            const { body } = message.body as { body: string };
            await env.DB.prepare("INSERT INTO events (body) VALUES (?)").bind(body).run();
          }
        },
      } satisfies WorkerHandler<typeof worker>;
      `,
      );

    const writeInfra = (queue?: string) =>
      project.write(
        "infra/main.ts",
        `
      import { artifacts, d1, queues, vectorize } from "@notation/cloudflare/resources";
      ${queue ? `import { worker } from "../runtime/api";` : ""}

      export const orders = new d1.D1Database("orders", {
        config: { DatabaseName: "${names.database}" },
      });
      export const products = new vectorize.VectorizeIndex("products", {
        config: { IndexName: "${names.index}", Config: { dimensions: 32, metric: "cosine" } },
      });
      export const agents = new artifacts.ArtifactsNamespace("agents", {
        config: { Namespace: "${names.namespace}" },
      });
      ${
        queue
          ? `export const events = new queues.Queue("events", {
        config: { QueueName: "${queue}" },
      });
      new queues.QueueConsumer("events-consumer", {
        config: { QueueId: events.outputRef("QueueId"), Type: "worker", ScriptName: worker.scriptName, MaxWaitTimeMs: 0 },
      });`
          : ""
      }
      `,
      );

    const queueNames = async () =>
      (await queuesWithPrefix(project.scope)).map((queue) => queue.queue_name);

    async function sendAndRead(body: string, rows: string[]) {
      expect(await poll(`${url}/send?body=${body}`)).toMatchObject({
        ok: true,
        body: "sent",
      });
      const expected = JSON.stringify(rows);
      const read = await poll(`${url}/rows`, {
        done: (fetched) => fetched.body === expected,
      });
      expect(read.body).toBe(expected);
    }

    beforeAll(() => {
      writeInfra(names.queue);
      writeWorker({ queue: true });
    });

    it("sends to and consumes the queue, and uses the database, the index and the namespace", async () => {
      await project.notation("deploy");
      const workers = await project.workerNames();
      expect(workers).toHaveLength(1);
      url = project.url(workers[0]!);

      const checked = await poll(`${url}/check`);
      expect(JSON.parse(checked.body ?? "")).toEqual({
        dimensions: 32,
        repos: 0,
        bindings: ["AGENTS", "DB", "EVENTS", "PRODUCTS"],
      });
      await sendAndRead("first", ["first"]);
    });

    it("changes nothing in a second deploy", async () => {
      const { nodes } = JSON.parse(await project.notation(["plan"]));
      expect(
        nodes.filter((node: { decision: string }) => node.decision !== "noop"),
      ).toEqual([]);
    });

    it("still sends to the queue after deploy renames it", async () => {
      writeInfra(names.renamed);
      await project.notation("deploy");

      expect(await queueNames()).toEqual([names.renamed]);
      await sendAndRead("second", ["first", "second"]);
    });

    // Cloudflare refuses to delete a queue that a Worker binds.
    it("deletes the queue in the deploy that removes it and its binding from code", async () => {
      writeInfra();
      writeWorker({ queue: false });
      await project.notation("deploy");

      expect(await queueNames()).toEqual([]);
    });

    it("destroys a Worker and the queue that it binds", async () => {
      writeInfra(names.queue);
      writeWorker({ queue: true });
      await project.notation("deploy");
      expect(await queueNames()).toEqual([names.queue]);

      await project.notation("destroy");

      expect(await queueNames()).toEqual([]);
      expect(await project.workerNames()).toEqual([]);
    });
  },
);
