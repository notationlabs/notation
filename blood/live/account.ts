import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect } from "vitest";

import { target, type Created } from "./targets";

export type Scenario = "coordinator" | "secrets" | "pipeline" | "sqs";

export class Account {
  constructor(
    readonly env: NodeJS.ProcessEnv,
    readonly prefix: string,
  ) {}

  async cf(path: string, method = "GET", body?: object) {
    const base = this.env.FAKE_CLOUD ?? "https://api.cloudflare.com";
    const response = await fetch(
      `${base}/client/v4/accounts/${this.env.CLOUDFLARE_ACCOUNT_ID}${path}`,
      {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          authorization: `Bearer ${this.env.CLOUDFLARE_API_TOKEN}`,
          ...(this.env.FAKE_CLOUD && { "x-fake-host": "api.cloudflare.com" }),
          ...(body && { "content-type": "application/json" }),
        },
        body: body && JSON.stringify(body),
      },
    );
    if (response.status === 404 && !body) return undefined;
    if (response.status === 204) return null;
    const envelope = (await response.json()) as {
      success: boolean;
      errors?: { code: number }[];
      result: any;
    };
    if (!response.ok || !envelope.success) {
      throw new Error(
        `${method} ${path} failed (HTTP ${response.status}, codes ${envelope.errors?.map((e) => e.code)})`,
      );
    }
    return envelope.result;
  }

  async sqs(operation: string, input: object) {
    const region = this.env.AWS_REGION;
    const { stdout } = await promisify(execFile)(
      this.env.CURL_BIN!,
      [
        "--disable",
        "--silent",
        "--show-error",
        "--max-time",
        "15",
        "--aws-sigv4",
        `aws:amz:${region}:sqs`,
        "--variable",
        "%AWS_ACCESS_KEY_ID",
        "--variable",
        "%AWS_SECRET_ACCESS_KEY",
        "--expand-user",
        "{{AWS_ACCESS_KEY_ID}}:{{AWS_SECRET_ACCESS_KEY}}",
        ...(this.env.AWS_SESSION_TOKEN
          ? [
              "--variable",
              "%AWS_SESSION_TOKEN",
              "--expand-header",
              "x-amz-security-token: {{AWS_SESSION_TOKEN}}",
            ]
          : []),
        "--header",
        "content-type: application/x-amz-json-1.0",
        "--header",
        `x-amz-target: AmazonSQS.${operation}`,
        "--data-binary",
        JSON.stringify(input),
        "--write-out",
        "\n%{http_code}",
        `https://sqs.${region}.amazonaws.com/`,
      ],
      { env: this.env },
    );
    const end = stdout.lastIndexOf("\n");
    const result = JSON.parse(stdout.slice(0, end) || "{}");
    if (stdout.slice(end + 1) !== "200") {
      if (/QueueDoesNotExist|NonExistentQueue/.test(result.__type)) {
        return undefined;
      }
      throw new Error(`SQS ${operation} failed (${result.__type})`);
    }
    return result;
  }

  async list(path: string, size: number) {
    const items = [];
    for (let page = 1; ; page++) {
      const result = await this.cf(
        `${path}${path.includes("?") ? "&" : "?"}page=${page}&per_page=${size}`,
      );
      if (result === null) return items;
      if (!Array.isArray(result)) throw new Error("Cannot list " + path);
      items.push(...result);
      if (result.length < size) return items;
    }
  }

  async leftovers(scenario: Scenario) {
    if (scenario === "sqs") {
      const urls: string[] = [];
      let NextToken;
      do {
        const page = await this.sqs("ListQueues", {
          QueueNamePrefix: this.prefix,
          MaxResults: 1000,
          NextToken,
        });
        urls.push(...(page.QueueUrls ?? []));
        NextToken = page.NextToken;
      } while (NextToken);
      return urls.sort();
    }
    const names: string[] = (await this.cf("/workers/scripts")).map(
      (w: { id: string }) => w.id,
    );
    if (scenario === "coordinator") {
      for (const ns of await this.list(
        "/workers/durable_objects/namespaces",
        1000,
      )) {
        names.push(`${ns.script} namespace ${ns.id}`);
      }
    }
    if (scenario === "pipeline") {
      for (const db of await this.list(
        "/d1/database?name=" + this.prefix,
        1000,
      )) {
        names.push(`${db.name} D1 ${db.uuid}`);
      }
      for (const queue of await this.list("/queues", 500)) {
        names.push(`${queue.queue_name} queue ${queue.queue_id}`);
      }
      for (const flow of await this.list(
        "/workflows?search=" + this.prefix,
        100,
      )) {
        names.push(`${flow.name} workflow`);
      }
    }
    return names.filter((name) => name.startsWith(this.prefix));
  }

  async verify(item: Created) {
    const { kind, name, id, parent } = item;
    if (!name.startsWith(this.prefix + "-") || !id) {
      throw new Error("Unconfirmed " + kind);
    }
    if (kind === "sqs") {
      expect(new URL(id).pathname.split("/").at(-1)).toBe(name);
      return Boolean(
        await this.sqs("GetQueueAttributes", {
          QueueUrl: id,
          AttributeNames: ["QueueArn"],
        }),
      );
    }
    const path = target(item);
    const found = await this.cf(path);
    if (!found) return;
    const actual = {
      worker: found.id,
      workflow: found.id,
      database: found.uuid,
      queue: found.queue_id,
      consumer: found.consumer_id,
    }[kind];
    if (actual !== id) {
      throw new Error(`Refusing to delete ${kind} ${name} with a different ID`);
    }
    if (kind === "workflow") expect(found.script_name).toBe(parent);
    return true;
  }

  async remove(item: Created) {
    if (!(await this.verify(item))) return;
    if (item.kind === "sqs") {
      await this.sqs("DeleteQueue", { QueueUrl: item.id });
    } else {
      await this.cf(target(item), "DELETE");
    }
  }
}
