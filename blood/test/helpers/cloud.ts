import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";

export type CloudRequest = {
  /** The call, such as `sqs CreateQueue` or `POST /queues`. */
  name: string;
  /** Whether it can change a resource. */
  writes: boolean;
};

type Reply = { status: number; body: string };

/** A request that is not a login check, which comes before the lock. */
export const beyondLogin = ({ name }: CloudRequest) =>
  name !== "sts GetCallerIdentity";

export type CloudCut = {
  /** The position of the request, from 0. */
  at: number;
  writesOnly?: boolean;
  effect: "lost" | "kept" | "answered";
};

type Interception = CloudCut & { then: () => void };

/** A request whose reply waits, as when the machine sleeps. */
type Stall = {
  at: number | ((request: CloudRequest) => boolean);
  reached: () => void;
  resumed: Promise<void>;
};

type Database = {
  uuid: string;
  name: string;
  jurisdiction?: string;
  read_replication: { mode: string };
};
type Version = {
  id: string;
  bindings: {
    type: string;
    name: string;
    service?: string;
    queue_name?: string;
    namespace_id?: string;
    class_name?: string;
    text?: string;
  }[];
  modules: { name: string; content_base64: string }[];
  compatibility_date: string;
};
type Worker = {
  id: string;
  name: string;
  logpush: boolean;
  version?: Version;
  tags?: string[];
  subdomain?: { enabled: boolean; previews_enabled: boolean };
};
type Workflow = {
  id: string;
  versions: { id: string }[];
  script_name: string;
  class_name: string;
  schedules?: { cron: string }[];
  scriptVersion: string;
};
type Namespace = { title: string; keys: Map<string, string> };
type Consumer = {
  consumer_id: string;
  queue_id: string;
  type: "worker" | "http_pull";
  script?: string;
  dead_letter_queue?: string;
  settings: Record<string, number>;
};
type Token = { name: string; policies: unknown[]; value: string };
type Queue = { queue_name: string; settings: Record<string, unknown> };

function publicVersion(version: Version, includeModules = false) {
  return result({
    ...version,
    modules: includeModules ? version.modules : undefined,
    bindings: version.bindings.map((binding) =>
      binding.type === "secret_text"
        ? { name: binding.name, type: binding.type }
        : binding,
    ),
  });
}

const json = (value: unknown, status = 200): Reply => ({
  status,
  body: JSON.stringify(value),
});
const result = (value: unknown) =>
  json({ success: true, result: value, result_info: {} });
export const cloudflareError = (
  status: number,
  code: number,
  message: string,
) => json({ success: false, errors: [{ code, message }] }, status);
const awsError = (type: string, message: string) =>
  json({ __type: type, message }, 400);

/**
 * The parts of AWS and Cloudflare that the inventory app uses, over HTTP. It
 * refuses the names and IDs that the real APIs refuse, so that a create that
 * runs twice fails here too. The TypeScript engine recognises some errors by
 * their text, so each message here is the one that the real API sends.
 */
export class FakeCloud {
  readonly lambdaUploads: Buffer[] = [];
  #functionName = "";
  readonly sqs = new Map<string, Record<string, string>>();
  readonly deletedQueueUrls: string[] = [];
  onQueueLookup?: (url: string) => void;
  readonly buses = new Set<string>();
  readonly workers = new Map<string, Worker>();
  readonly versions = new Map<string, Version[]>();
  readonly workerSecrets = new Map<string, Map<string, string>>();
  readonly workflows = new Map<string, Workflow>();
  readonly indexes = new Map<string, { name: string }>();
  readonly artifacts = new Map<string, { namespace: string }>();
  readonly databases = new Map<string, Database>();
  readonly databaseTags = new Map<string, Record<string, string>>();
  readonly tokens = new Map<string, Token>();
  readonly namespaces = new Map<string, Namespace>();
  /** Already deployed outside the inventory app. */
  readonly externalQueueWorkers = new Set<string>();
  readonly consumers = new Map<string, Consumer>();
  readonly queueTags = new Map<string, Record<string, string>>();
  readonly queues = new Map<string, Queue>();
  readonly buckets = new Map<string, { storage_class: string }>();
  readonly logins: string[] = [];
  readonly requests: CloudRequest[] = [];
  /** Requests that this fake has no answer for. A test must have none. */
  readonly unknown: string[] = [];
  /** Delays every answer, so that a deploy is still running when a test looks. */
  delay = 0;
  /** The account of the credentials, which STS returns. */
  account = "123456789012";
  /** Give another region or account its own inventory. */
  routeTo?: (host: string, request: IncomingMessage) => FakeCloud | undefined;
  /** Set to refuse a call. */
  refuse:
    ((request: CloudRequest, body: Buffer) => Reply | undefined) | undefined;

  trace?: (index: number, event: string) => void;

  #server: Server;
  #ids = 0;
  #paused: Promise<void> | undefined;
  #cut: Interception | undefined;
  #stall: Stall | undefined;

  constructor() {
    this.#server = createServer(async (incoming, outgoing) => {
      let body: Buffer;
      try {
        body = await read(incoming);
      } catch {
        return;
      }
      const host = String(incoming.headers["x-fake-host"]);
      const url = new URL(incoming.url!, this.url);
      const params = new URLSearchParams(body.toString());
      // STS is also a request, because the engines check the AWS target of a
      // stage with it, and tests set the account that it returns.
      if (
        host.startsWith("sts.") &&
        params.get("Action") === "GetCallerIdentity"
      ) {
        this.logins.push("sts GetCallerIdentity");
      }
      if (
        host === "api.cloudflare.com" &&
        incoming.url?.endsWith("/tokens/verify")
      ) {
        this.logins.push("Cloudflare verify");
        outgoing.writeHead(200, { "content-type": "application/json" });
        outgoing.end(result({ id: "test", status: "active" }).body);
        return;
      }
      const cloud = this.routeTo?.(host, incoming) ?? this;
      const { request, run: answer } = cloud.#route(incoming, body, host, url);
      const run = () => {
        try {
          return answer();
        } catch (error) {
          // A CLI that was killed can leave a curl with a part of the body.
          if (!(error instanceof SyntaxError)) throw error;
          return json({ message: "The body is not JSON" }, 400);
        }
      };
      const index = this.requests.push(request) - 1;
      this.trace?.(index, `received ${body.length} bytes`);
      const cut = this.#interception(index, request);
      if (cut && cut.effect !== "answered") {
        const { effect, then } = cut;
        const reply = effect === "kept" ? run() : undefined;
        this.trace?.(index, `cut ${effect} ${reply?.status ?? ""}`);
        then();
        incoming.socket.destroy();
        return;
      }
      const reply = this.refuse?.(request, body) ?? run();
      this.trace?.(index, `processed ${reply.status}`);
      if (
        this.#stall?.at === index ||
        (typeof this.#stall?.at === "function" && this.#stall.at(request))
      ) {
        this.#stall.reached();
        await this.#stall.resumed;
      }
      if (this.#paused && beyondLogin(request)) {
        const paused = this.#paused;
        this.#paused = undefined;
        await paused;
      }
      if (this.delay) {
        await new Promise((resolve) => setTimeout(resolve, this.delay));
      }
      outgoing.writeHead(reply.status, { "content-type": "application/json" });
      outgoing.end(reply.body, () => {
        this.trace?.(index, cut ? "cut after reply" : "answered");
        cut?.then();
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) =>
      this.#server.listen(0, "127.0.0.1", resolve),
    );
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  get writes(): string[] {
    return this.requests.filter((r) => r.writes).map((r) => r.name);
  }

  /** Gives this cloud the resources of another. */
  copy(other: FakeCloud): void {
    const from = structuredClone({
      sqs: other.sqs,
      buses: other.buses,
      workers: other.workers,
      versions: other.versions,
      workerSecrets: other.workerSecrets,
      workflows: other.workflows,
      indexes: other.indexes,
      artifacts: other.artifacts,
      databases: other.databases,
      databaseTags: other.databaseTags,
      tokens: other.tokens,
      namespaces: other.namespaces,
      queues: other.queues,
      queueTags: other.queueTags,
      consumers: other.consumers,
      buckets: other.buckets,
    });
    for (const [url, queue] of from.sqs) this.sqs.set(url, queue);
    for (const name of from.buses) this.buses.add(name);
    for (const [id, item] of from.workers) this.workers.set(id, item);
    for (const [id, item] of from.versions) this.versions.set(id, item);
    for (const [id, item] of from.workerSecrets) {
      this.workerSecrets.set(id, item);
    }
    for (const [id, item] of from.workflows) this.workflows.set(id, item);
    for (const [id, item] of from.indexes) this.indexes.set(id, item);
    for (const [id, item] of from.artifacts) this.artifacts.set(id, item);
    for (const [id, item] of from.databases) this.databases.set(id, item);
    for (const [id, item] of from.databaseTags) this.databaseTags.set(id, item);
    for (const [id, item] of from.tokens) this.tokens.set(id, item);
    for (const [id, item] of from.namespaces) this.namespaces.set(id, item);
    for (const [id, item] of from.queueTags) this.queueTags.set(id, item);
    for (const name of other.externalQueueWorkers) {
      this.externalQueueWorkers.add(name);
    }
    for (const [id, item] of from.consumers) this.consumers.set(id, item);
    for (const [id, item] of from.queues) this.queues.set(id, item);
    for (const [name, item] of from.buckets) this.buckets.set(name, item);
    this.#ids = other.#ids;
  }

  /** Keeps a deploy running until a second CLI has finished. */
  pauseNextReply(): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#paused = promise;
    return resolve;
  }

  /** Forgets the requests so far, so that `intercept` counts from 0. */
  resetRequests(): void {
    this.logins.length = 0;
    this.requests.length = 0;
    this.#cut = undefined;
  }

  #interception(index: number, request: CloudRequest) {
    if (this.#cut?.writesOnly) {
      if (!request.writes) return;
      index = this.writes.length - 1;
    }
    return this.#cut?.at === index ? this.#cut : undefined;
  }

  /** Runs `then` before the change, after it, or once the reply is sent. */
  intercept(cut: Interception): void {
    this.#cut = cut;
  }

  /** Withholds matching replies until `resume`. */
  stall(
    at: Stall["at"],
    count = 1,
  ): { reached: Promise<void>; resume: () => void } {
    const reached = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    this.#stall = {
      at,
      reached() {
        if (--count === 0) reached.resolve();
      },
      resumed: resumed.promise,
    };
    return { reached: reached.promise, resume: resumed.resolve };
  }

  /** Every resource in the cloud, by its kind and its key. */
  inventory(): string[] {
    return [
      ...[...this.sqs.keys()].map((url) => `sqs ${url}`),
      ...[...this.buses].map((name) => `bus ${name}`),
      ...[...this.tokens.keys()].map((id) => `token ${id}`),
      ...[...this.namespaces].flatMap(([id, { keys }]) => [
        `namespace ${id}`,
        ...[...keys.keys()].map((key) => `key ${id} ${key}`),
      ]),
      ...[...this.workers.keys()].map((name) => `worker ${name}`),
      ...[...this.workflows.keys()].map((name) => `workflow ${name}`),
      ...[...this.indexes.keys()].map((name) => `index ${name}`),
      ...[...this.artifacts.keys()].map((name) => `artifacts ${name}`),
      ...[...this.databases.keys()].map((id) => `database ${id}`),
      ...[...this.databaseTags.keys()].map((id) => `database tags ${id}`),
      ...[...this.queueTags.keys()].map((id) => `queue tags ${id}`),
      ...[...this.consumers.values()].map((c) => `consumer ${c.consumer_id}`),
      ...[...this.queues.keys()].map((id) => `queue ${id}`),
      ...[...this.buckets.keys()].map((name) => `bucket ${name}`),
    ].sort();
  }

  #route(
    incoming: IncomingMessage,
    body: Buffer,
    host: string,
    url: URL,
  ): { request: CloudRequest; run: () => Reply } {
    const method = incoming.method!;
    const target = String(incoming.headers["x-amz-target"] ?? "").split(".")[1];
    if (target) {
      const service = host.split(".")[0]!;
      const name = `${service} ${target}`;
      return {
        request: { name, writes: !/ (Get|Describe|List)/.test(name) },
        run: () => {
          const input = JSON.parse(body.toString());
          return (
            (service === "sqs"
              ? this.#sqsCall(host, target, input)
              : service === "events"
                ? this.#eventsCall(host, target, input)
                : undefined) ?? this.#missing(name)
          );
        },
      };
    }
    if (host.startsWith("sts.")) {
      return {
        request: { name: "sts GetCallerIdentity", writes: false },
        run: () => ({
          status: 200,
          body: `<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:iam::${this.account}:user/test</Arn><UserId>test</UserId><Account>${this.account}</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`,
        }),
      };
    }
    const path = url.pathname.replace(/^\/client\/v4\/accounts\/[^/]+/, "");
    const name = `${method} ${path}`;
    if (host.startsWith("lambda.")) {
      return {
        request: { name, writes: method !== "GET" },
        run: () => this.#lambda(name, body) ?? this.#missing(name),
      };
    }
    return {
      request: { name, writes: method !== "GET" },
      run: () =>
        (host === "api.cloudflare.com"
          ? this.#cloudflareCall(method, path, url.searchParams, incoming, body)
          : undefined) ?? this.#missing(`${host} ${name}`),
    };
  }

  #lambda(name: string, body: Buffer): Reply | undefined {
    switch (name) {
      case "POST /2015-03-31/functions":
      case `PUT /2015-03-31/functions/${this.#functionName}/code`: {
        const input = JSON.parse(body.toString());
        if (input.FunctionName) {
          this.#functionName = input.FunctionName;
        }
        const code = (input.Code ?? input).ZipFile;
        this.lambdaUploads.push(Buffer.from(code, "base64"));
        return json({});
      }
      case `GET /2015-03-31/functions/${this.#functionName}`: {
        const bytes = this.lambdaUploads.at(-1);
        if (!bytes) {
          return json({ __type: "ResourceNotFoundException" }, 404);
        }
        return json({
          Configuration: {
            FunctionName: this.#functionName,
            FunctionArn: `arn:aws:lambda:eu-west-2:123456789012:function:${this.#functionName}`,
            Role: "arn:aws:iam::123456789012:role/example",
            Handler: "bootstrap",
            PackageType: "Zip",
            Runtime: "provided.al2023",
            Architectures: ["arm64"],
            RevisionId: String(this.lambdaUploads.length),
            State: "Active",
            CodeSha256: createHash("sha256").update(bytes).digest("base64"),
          },
        });
      }
      case `GET /2020-06-30/functions/${this.#functionName}/code-signing-config`:
        return json({});
    }
  }

  #missing(name: string): Reply {
    this.unknown.push(name);
    return json({ message: `The fake cloud has no ${name}` }, 501);
  }

  #sqsCall(host: string, target: string, input: any): Reply | undefined {
    const absent = () =>
      awsError(
        "com.amazonaws.sqs#QueueDoesNotExist",
        "The specified queue does not exist.",
      );
    const region = host.split(".")[1];
    const address = (name: string) =>
      `https://sqs.${region}.amazonaws.com/${this.account}/${name}`;
    if (target === "ListQueues") {
      return json({
        QueueUrls: [...this.sqs.keys()].filter((url) =>
          url
            .split("/")
            .at(-1)!
            .startsWith(input.QueueNamePrefix ?? ""),
        ),
      });
    }
    if (target === "CreateQueue") {
      const url = address(input.QueueName);
      const existing = this.sqs.get(url);
      if (existing) {
        // SQS returns the existing URL on an identical create. Both engines
        // must check GetQueueUrl before claiming it.
        if (isDeepStrictEqual(existing, input.Attributes ?? {})) {
          return json({ QueueUrl: url });
        }
        return awsError(
          "com.amazonaws.sqs#QueueNameExists",
          "A queue already exists with the same name and a different value.",
        );
      }
      this.sqs.set(url, { ...input.Attributes });
      return json({ QueueUrl: url });
    }
    if (target === "GetQueueUrl") {
      const url = address(input.QueueName);
      this.onQueueLookup?.(url);
      return this.sqs.has(url) ? json({ QueueUrl: url }) : absent();
    }
    const attributes = this.sqs.get(input.QueueUrl);
    if (!attributes) return absent();
    switch (target) {
      case "GetQueueAttributes":
        return json({
          Attributes: {
            VisibilityTimeout: "30",
            MessageRetentionPeriod: "345600",
            DelaySeconds: "0",
            ReceiveMessageWaitTimeSeconds: "0",
            MaximumMessageSize: "1048576",
            ...attributes,
            QueueArn: `arn:aws:sqs:${region}:${this.account}:${input.QueueUrl.split("/").at(-1)}`,
          },
        });
      case "SetQueueAttributes":
        Object.assign(attributes, input.Attributes);
        return json({});
      case "DeleteQueue":
        this.deletedQueueUrls.push(input.QueueUrl);
        this.sqs.delete(input.QueueUrl);
        return json({});
    }
    return undefined;
  }

  #eventsCall(
    host: string,
    target: string,
    { Name: name }: any,
  ): Reply | undefined {
    const known = this.buses.has(name);
    switch (target) {
      case "CreateEventBus":
        if (known) {
          return awsError(
            "ResourceAlreadyExistsException",
            `Event bus ${name} already exists.`,
          );
        }
        this.buses.add(name);
        return json({});
      case "DescribeEventBus":
        return known
          ? json({
              Name: name,
              Arn: `arn:aws:events:${host.split(".")[1]}:${this.account}:event-bus/${name}`,
            })
          : awsError(
              "ResourceNotFoundException",
              `Event bus ${name} does not exist.`,
            );
      case "DeleteEventBus":
        this.buses.delete(name);
        return json({});
    }
    return undefined;
  }

  #cloudflareCall(
    method: string,
    path: string,
    query: URLSearchParams,
    incoming: IncomingMessage,
    body: Buffer,
  ): Reply | undefined {
    const parts = path.split("/").slice(1).map(decodeURIComponent);
    if (path.startsWith("/storage/kv/namespaces")) {
      return this.#kvCall(method, parts.slice(3), query, incoming, body);
    }
    const input = body.length ? JSON.parse(body.toString()) : {};
    if (parts[0] === "workers") {
      return this.#workerCall(method, parts.slice(1), query, input);
    }
    if (path === "/workflows" && method === "GET") {
      return result([...this.workflows.keys()].map((name) => ({ name })));
    }
    if (parts[0] === "workflows" && parts[1]) {
      const name = parts[1];
      if (method === "PUT") {
        const version = this.workers.get(input.script_name)?.version;
        if (!version) {
          return cloudflareError(
            500,
            10001,
            "workflows.api.error.internal_server",
          );
        }
        // The workflow keeps running this version until the next PUT.
        const old = this.workflows.get(name);
        const id = old?.id ?? `flow-${++this.#ids}`;
        const versions = [
          { id: `revision-${++this.#ids}` },
          ...(old?.versions ?? []),
        ];
        this.workflows.set(name, {
          ...input,
          id,
          versions,
          scriptVersion: version.id,
        });
        return result({
          name,
          id,
          script_name: input.script_name,
          class_name: input.class_name,
        });
      }
      const flow = this.workflows.get(name);
      if (!flow) {
        return cloudflareError(
          404,
          10200,
          "workflows.api.error.workflow.not_found",
        );
      }
      if (method === "DELETE") {
        this.workflows.delete(name);
        return result({ status: "ok", success: true });
      }
      if (method === "GET") {
        if (parts[2] === "versions") return result(flow.versions);
        const { script_name, class_name, schedules } = flow;
        return result({
          name,
          id: flow.id,
          script_name,
          class_name,
          schedules: schedules?.length
            ? schedules.toSorted((a, b) =>
                Buffer.compare(Buffer.from(a.cron), Buffer.from(b.cron)),
              )
            : undefined,
        });
      }
    }
    if (path.startsWith("/vectorize/v2/indexes")) {
      const name = parts[3];
      if (method === "POST" && !name) {
        if (this.indexes.has(input.name)) {
          return cloudflareError(
            409,
            3002,
            `vectorize.index.duplicate_name - Index name "${input.name}"`,
          );
        }
        this.indexes.set(input.name, input);
        return result(input);
      }
      if (!name) return undefined;
      if (!this.indexes.has(name)) {
        return cloudflareError(
          404,
          3000,
          `vectorize.index.not_found - Index name "${name}"`,
        );
      }
      if (method === "GET") return result(this.indexes.get(name));
      if (method === "DELETE") {
        this.indexes.delete(name);
        return result(null);
      }
    }
    if (path.startsWith("/artifacts/namespaces")) {
      const name = parts[2]?.toLowerCase();
      if (method === "POST" && !name) {
        const key = input.namespace.toLowerCase();
        if (this.artifacts.has(key)) {
          return cloudflareError(409, 10201, "Namespace already exists");
        }
        this.artifacts.set(key, input);
        return result(input);
      }
      if (!name) return undefined;
      if (!this.artifacts.has(name)) {
        return cloudflareError(404, 10200, "Namespace not found");
      }
      if (method === "GET") return result(this.artifacts.get(name));
      if (method === "DELETE") {
        this.artifacts.delete(name);
        return { status: 204, body: "" };
      }
    }
    if (parts[0] === "tokens") {
      return this.#tokenCall(method, parts.slice(1), input);
    }
    if (path === "/d1/database" && method === "GET") {
      return result(
        [...this.databases.values()].filter((db) =>
          db.name.includes(query.get("name") ?? ""),
        ),
      );
    }
    if (path.startsWith("/d1/database")) {
      return this.#databaseCall(method, parts[2], input);
    }
    if (path === "/tags") {
      const type = input.resource_type ?? query.get("resource_type");
      const id = input.resource_id ?? query.get("resource_id");
      if (!["d1_database", "queue"].includes(type) || !id) return undefined;
      const tags = type === "queue" ? this.queueTags : this.databaseTags;
      if (method === "DELETE") {
        tags.delete(id);
        return { status: 204, body: "" };
      }
      if (method === "PUT") {
        const expected = tags.has(id) ? undefined : "v1:empty";
        if (incoming.headers["if-match"] !== expected) {
          return cloudflareError(
            412,
            1019,
            "ETag mismatch: resource has been modified",
          );
        }
        tags.set(id, input.tags);
      }
      return result({
        id,
        type,
        name: "",
        tags: tags.get(id) ?? {},
        etag: tags.has(id) ? "v1:tagged" : "v1:empty",
      });
    }
    if (parts[0] === "queues") {
      if (parts[1] && parts[2] === "consumers") {
        return this.#consumerCall(method, parts[1], parts[3], input);
      }
      return this.#queueCall(method, parts[1], query, input);
    }
    if (path.startsWith("/r2/buckets")) {
      return this.#bucketCall(method, parts[2], incoming, input);
    }
    return undefined;
  }

  #workerCall(
    method: string,
    [api, name, part, id]: string[],
    query: URLSearchParams,
    input: any,
  ): Reply | undefined {
    if (api === "scripts" && !name && method === "GET") {
      return result([...this.workers.keys()].map((id) => ({ id })));
    }
    if (
      api === "durable_objects" &&
      name === "namespaces" &&
      method === "GET"
    ) {
      return result(
        [...this.workers.values()].flatMap((worker) =>
          (worker.version?.bindings ?? [])
            .filter((b) => b.type === "durable_object_namespace")
            .map((b) => ({
              id: b.namespace_id,
              script: worker.name,
              class: b.class_name,
            })),
        ),
      );
    }
    if (api === "subdomain" && method === "GET") {
      return result({ subdomain: "team" });
    }
    if (api === "tails" && name === "by-consumer" && method === "GET") {
      return result([]);
    }
    if (api === "workers" && !name && method === "POST") {
      if (this.workers.has(input.name)) {
        return cloudflareError(
          409,
          10040,
          `A Worker with the name '${input.name}' already exists. Choose a different name.`,
        );
      }
      const id = `worker-${++this.#ids}`;
      this.workers.set(input.name, {
        id,
        subdomain: { enabled: false, previews_enabled: true },
        ...input,
      });
      return result({ ...input, id });
    }
    if (!name) return undefined;
    const worker = this.workers.get(name);
    if (!worker) {
      return cloudflareError(
        404,
        10007,
        "This Worker does not exist on your account.",
      );
    }
    const { version, ...settings } = worker;
    if (api === "scripts" && part === "deployments" && method === "GET") {
      return result({
        deployments: version
          ? [{ versions: [{ percentage: 100, version_id: version.id }] }]
          : [],
      });
    }
    // Cloudflare deploys a new version that also has the secret.
    if (api === "scripts" && part === "secrets" && method === "PUT") {
      const secrets = new Map(this.workerSecrets.get(version!.id));
      secrets.set(input.name, input.text);
      worker.version = {
        ...version!,
        id: `version-${++this.#ids}`,
        bindings: [...version!.bindings, input],
      };
      this.versions.set(name, [
        worker.version,
        ...(this.versions.get(name) ?? []),
      ]);
      this.workerSecrets.set(worker.version.id, secrets);
      return result({ name: input.name, type: input.type });
    }
    if (api === "workers" && part === "versions") {
      // A new deployment leaves the older versions addressable. Code is
      // returned only when the caller asks for the modules.
      const history = this.versions.get(name) ?? [];
      if (method === "GET" && !id) {
        return result(history.map(({ id }) => ({ id })));
      }
      if (method === "GET" && id) {
        const found = history.find((item) => item.id === id);
        return found
          ? publicVersion(
              found,
              query.get("include")?.split(",").includes("modules"),
            )
          : cloudflareError(404, 10071, "Version not found");
      }
      if (method === "POST" && !id && query.get("deploy") === "true") {
        for (const binding of input.bindings) {
          if (
            binding.type === "queue" &&
            ![...this.queues.values()].some(
              (queue) => queue.queue_name === binding.queue_name,
            )
          ) {
            return cloudflareError(
              400,
              11000,
              `Queue '${binding.queue_name}' not found.`,
            );
          }
          if (
            binding.type === "service" &&
            !this.workers.has(binding.service)
          ) {
            return cloudflareError(
              400,
              10143,
              `Service binding '${binding.name}' references Worker '${binding.service}' which was not found. Verify the Worker exists in your account and that the service name in your configuration is correct.`,
            );
          }
        }
        const secrets = new Map<string, string>();
        for (const binding of input.bindings) {
          if (
            binding.type === "durable_object_namespace" &&
            !binding.script_name
          ) {
            binding.namespace_id = `ns-${binding.class_name}`;
          }
          if (binding.type !== "secret_text" && binding.type !== "inherit") {
            continue;
          }
          const value =
            binding.type === "inherit"
              ? this.workerSecrets.get(binding.version_id)?.get(binding.name)
              : binding.text;
          if (!value) return cloudflareError(400, 10021, "Invalid secret");
          secrets.set(binding.name, value);
          binding.type = "secret_text";
          binding.text = value;
          delete binding.version_id;
        }
        worker.version = { ...input, id: `version-${++this.#ids}` };
        this.versions.set(name, [worker.version!, ...history]);
        this.workerSecrets.set(worker.version!.id, secrets);
        return publicVersion(worker.version!);
      }
    }
    const incoming = [...this.workers.values()]
      .filter((w) =>
        w.version?.bindings.some(
          (b) => b.type === "service" && b.service === name,
        ),
      )
      .map((w) => ({ service: w.name }));
    if (api === "scripts" && part === "references" && method === "GET") {
      return result({
        services: { incoming, outgoing: [], pages_function: false },
      });
    }
    if (api !== "workers" || part) return undefined;
    if (method === "GET") return result(settings);
    if (method === "PATCH") {
      Object.assign(worker, input);
      return result({ ...settings, ...input });
    }
    if (method === "DELETE") {
      for (const consumer of this.consumers.values()) {
        if (consumer.script === name) {
          return cloudflareError(
            400,
            10142,
            `Cannot delete Worker '${name}' while it consumes a queue.`,
          );
        }
      }
      if (incoming.length && query.get("force") !== "true") {
        return cloudflareError(
          400,
          10142,
          `Cannot delete service '${name}' because it is still referenced by service bindings in Workers '${incoming.map((w) => w.service).join(", ")}'. Please remove bindings pointing to it and try again.`,
        );
      }
      for (const item of this.versions.get(name) ?? []) {
        this.workerSecrets.delete(item.id);
      }
      this.versions.delete(name);
      this.workers.delete(name);
      return json({ success: true });
    }
    return undefined;
  }

  #tokenCall(
    method: string,
    [id, part]: string[],
    input: any,
  ): Reply | undefined {
    if (id === "permission_groups") {
      return result([
        {
          id: "queues-read",
          name: "Queues Read",
          scopes: ["com.cloudflare.api.account"],
          is_selectable: true,
        },
      ]);
    }
    const issue = () => `token-value-${++this.#ids}`;
    if (!id) {
      const created = `token-${++this.#ids}`;
      const token = { ...input, value: issue() };
      this.tokens.set(created, token);
      return result({ ...token, id: created });
    }
    const token = this.tokens.get(id);
    if (!token) return cloudflareError(404, 1003, "Token not found");
    if (method === "PUT" && part === "value") {
      token.value = issue();
      return result(token.value);
    }
    if (method === "PUT") Object.assign(token, input);
    if (method === "DELETE") this.tokens.delete(id);
    const { value, ...shown } = token;
    return result({ ...shown, id });
  }

  #databaseCall(
    method: string,
    id: string | undefined,
    input: any,
  ): Reply | undefined {
    const named = (name: string) =>
      [...this.databases.values()].find((db) => db.name === name);
    if (method === "POST" && !id) {
      if (named(input.name)) {
        return cloudflareError(
          409,
          7502,
          `Database with name: '${input.name}' already exists`,
        );
      }
      const uuid = `01234567-89ab-cdef-0123-${String(++this.#ids).padStart(12, "0")}`;
      const db = {
        uuid,
        name: input.name,
        jurisdiction: input.jurisdiction,
        read_replication: input.read_replication ?? { mode: "disabled" },
      };
      this.databases.set(uuid, db);
      return result(db);
    }
    if (!id) return undefined;
    const db = this.databases.get(id) ?? named(id);
    if (!db) {
      return cloudflareError(
        404,
        7404,
        `The database ${id} could not be found`,
      );
    }
    if (method === "GET") return result(db);
    if (method === "PUT") {
      db.read_replication = input.read_replication;
      return result(db);
    }
    if (method === "DELETE") {
      // Cloudflare retains tags even after deleting a database.
      this.databases.delete(db.uuid);
      return result(null);
    }
    return undefined;
  }

  #kvCall(
    method: string,
    [id, collection, key]: string[],
    query: URLSearchParams,
    incoming: IncomingMessage,
    body: Buffer,
  ): Reply | undefined {
    const list = () =>
      [...this.namespaces].map(([id, { title }]) => ({ id, title }));
    const taken = (title: string) =>
      list().some((item) => item.title === title && item.id !== id);
    if (!id) {
      if (method === "GET") return result(list());
      const title = JSON.parse(body.toString())?.title;
      if (typeof title !== "string" || !title.trim()) {
        return cloudflareError(400, 10000, "Missing namespace title");
      }
      if (taken(title)) {
        return cloudflareError(
          400,
          10014,
          "a namespace with this account ID and title already exists",
        );
      }
      const created = `ns-${++this.#ids}`;
      this.namespaces.set(created, { title, keys: new Map() });
      return result({ id: created, title });
    }
    const found = this.namespaces.get(id);
    if (!found) return cloudflareError(404, 10013, "namespace not found");
    if (collection === "keys") {
      const prefix = query.get("prefix") ?? "";
      return result(
        [...found.keys.keys()]
          .filter((name) => name.startsWith(prefix))
          .map((name) => ({ name })),
      );
    }
    if (collection === "values") {
      if (method === "PUT") {
        found.keys.set(key!, formValue(incoming, body));
        return result({});
      }
      if (method === "DELETE") {
        // Cloudflare deletes a missing key without an error.
        found.keys.delete(key!);
        return result({});
      }
      const value = found.keys.get(key!);
      return value === undefined
        ? cloudflareError(404, 10009, "get: 'key not found'")
        : { status: 200, body: value };
    }
    if (method === "GET") return result({ id, title: found.title });
    if (method === "PUT") {
      const { title } = JSON.parse(body.toString());
      if (taken(title)) {
        return cloudflareError(
          400,
          10014,
          "a namespace with this account ID and title already exists",
        );
      }
      found.title = title;
      return result({});
    }
    this.namespaces.delete(id);
    return result({});
  }

  #consumerCall(
    method: string,
    queueId: string,
    id: string | undefined,
    input: any,
  ): Reply | undefined {
    const queue = this.queues.get(queueId);
    if (!queue) {
      return cloudflareError(
        404,
        11000,
        `Queue '${queueId}' not found. Please verify it exists and try again.`,
      );
    }
    const found = this.consumers.get(queueId);
    if (id && found?.consumer_id !== id) {
      return cloudflareError(
        404,
        11006,
        `Queue consumer '${id}' not found. Please make sure it exists and try again.`,
      );
    }
    if (method === "GET") return result(id ? found : found ? [found] : []);
    if (method === "DELETE" && id) {
      this.consumers.delete(queueId);
      return result({});
    }
    if (method === "POST" && found) {
      return cloudflareError(
        400,
        11004,
        `Queue '${queue.queue_name}' (UUID '${queueId}') already has a consumer.`,
      );
    }
    if (method !== (id ? "PUT" : "POST")) return undefined;
    const worker = input.type === "worker";
    if (
      worker !== !!input.script_name ||
      (found && found.type !== input.type)
    ) {
      return cloudflareError(400, 11003, "Invalid consumer type or script");
    }
    if (
      worker &&
      !this.externalQueueWorkers.has(input.script_name) &&
      !this.workers.get(input.script_name)?.version
    ) {
      return cloudflareError(
        404,
        10007,
        "This Worker does not exist on your account.",
      );
    }
    const consumer: Consumer = {
      queue_id: queueId,
      consumer_id: id ?? (++this.#ids).toString(16).padStart(32, "0"),
      type: input.type,
      script: found?.script ?? input.script_name,
      dead_letter_queue: input.dead_letter_queue,
      settings: {
        batch_size: 10,
        max_retries: 3,
        retry_delay: 0,
        max_wait_time_ms: 5000,
        ...(!worker && { visibility_timeout_ms: 30000 }),
        ...input.settings,
      },
    };
    this.consumers.set(queueId, consumer);
    // Blueprint observations T5 and T6 distinguish the write response
    // from GET. PUT echoes even a script change that did not take effect.
    const { script, ...stored } = consumer;
    return result({ ...stored, script_name: input.script_name });
  }

  #queueCall(
    method: string,
    id: string | undefined,
    query: URLSearchParams,
    input: any,
  ): Reply | undefined {
    const show = (id: string, { queue_name, settings }: Queue) => ({
      queue_id: id,
      queue_name,
      settings: {
        delivery_delay: 0,
        delivery_paused: false,
        message_retention_period: 345600,
        ...settings,
      },
    });
    if (!id && method === "POST") {
      if (typeof input?.queue_name !== "string" || !input.queue_name.trim()) {
        return cloudflareError(400, 10000, "Missing queue name");
      }
    }
    const taken = [...this.queues].some(
      ([other, { queue_name }]) =>
        other !== id && queue_name === input.queue_name,
    );
    if (!id) {
      if (method === "GET") {
        return result(
          [...this.queues]
            .filter(
              ([, q]) =>
                !query.has("name") ||
                query.getAll("name").includes(q.queue_name),
            )
            .map(([id, q]) => show(id, q)),
        );
      }
      if (taken) return cloudflareError(409, 11009, "Queue name is taken");
      const created = (++this.#ids).toString(16).padStart(32, "0");
      this.queues.set(created, input);
      return result(show(created, input));
    }
    const found = this.queues.get(id);
    if (!found)
      return cloudflareError(
        404,
        11000,
        `Queue '${id}' not found. Please verify it exists and try again.`,
      );
    if (method === "GET") return result(show(id, found));
    if (method === "PUT") {
      if (taken) return cloudflareError(409, 11009, "Queue name is taken");
      this.queues.set(id, input);
      return result(show(id, input));
    }
    for (const producer of this.workers.values()) {
      if (
        producer.version?.bindings.some(
          (binding) =>
            binding.type === "queue" && binding.queue_name === found.queue_name,
        )
      ) {
        return cloudflareError(400, 11005, "Queue has a Worker producer");
      }
    }
    for (const consumer of this.consumers.values()) {
      if (consumer.dead_letter_queue === found.queue_name) {
        return cloudflareError(400, 11005, "Queue is a dead-letter queue");
      }
    }
    this.consumers.delete(id);
    this.queues.delete(id);
    return result({});
  }

  #bucketCall(
    method: string,
    name: string | undefined,
    incoming: IncomingMessage,
    input: any,
  ): Reply | undefined {
    if (!name) {
      if (typeof input?.name !== "string" || !input.name.trim()) {
        return cloudflareError(400, 10000, "Missing bucket name");
      }
      if (this.buckets.has(input.name)) {
        return cloudflareError(
          409,
          10004,
          "The bucket you tried to create already exists, and you own it.",
        );
      }
      const storage_class = input.storageClass ?? "Standard";
      this.buckets.set(input.name, { storage_class });
      return result({ name: input.name, storage_class });
    }
    const found = this.buckets.get(name);
    if (!found)
      return cloudflareError(
        404,
        10006,
        "The specified bucket does not exist.",
      );
    if (method === "GET") return result({ name, ...found });
    if (method === "PATCH") {
      found.storage_class = String(incoming.headers["cf-r2-storage-class"]);
      return result({});
    }
    this.buckets.delete(name);
    return result({});
  }
}

async function read(incoming: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) chunks.push(chunk);
  return Buffer.concat(chunks);
}

/** The field `value` of a form, or the whole body if it isn't a form. */
function formValue(incoming: IncomingMessage, body: Buffer): string {
  const boundary = /boundary=(.+)$/.exec(
    String(incoming.headers["content-type"]),
  )?.[1];
  if (!boundary) return body.toString();
  const part = body
    .toString()
    .split(`--${boundary}`)
    .find((part) => part.includes('name="value"'))!;
  return part.slice(part.indexOf("\r\n\r\n") + 4, -2);
}
