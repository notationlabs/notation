import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { token } from "./coordinator";

/**
 * Decides what happens to a write when the CLI first sends it. The CLI sends
 * a write again if its connection drops before the answer, and that copy goes
 * straight to the coordinator.
 */
export type Route = (write: StateWrite, proxy: StateProxy) => Promise<void>;

/** Faults for `StateProxy.route`. Another one is a function like these. */
export const faults = {
  async "loses each write"(_write, proxy) {
    proxy.drop();
  },
  async "loses the answer to each write"(write, proxy) {
    await write.send();
    proxy.drop();
  },
  async "repeats each write"(write) {
    await write.send();
    await write.send();
    write.answer();
  },
} satisfies Record<string, Route>;

export const deliver: Route = async (write) => {
  await write.send();
  write.answer();
};

type Mutation = {
  definition: { name: string };
  id: string;
  /** Absent when the write deletes the row. */
  nextState?: { holder?: unknown };
};

type Sockets = { cli: WebSocket; coordinator: WebSocket };

/** A change to the lock, or to the record of a resource. */
export interface StateWrite {
  name: string;
  changesRecord: boolean;
  /** Also true for a renewal. */
  takesLock: boolean;
  /** What the coordinator answered first. */
  result: "committed" | "refused" | undefined;
  /** Passes the write to the coordinator and waits for its answer. */
  send(): Promise<void>;
  /** Passes the coordinator's answer to the CLI. */
  answer(): void;
}

/** A write of the TypeScript engine. */
class SocketWrite implements StateWrite {
  result: StateWrite["result"];
  readonly changesRecord: boolean;
  readonly takesLock: boolean;
  readonly name: string;
  #waiting: ((answer: string) => void)[] = [];
  #answers: string[] = [];

  constructor(
    readonly text: string,
    { definition, id, nextState }: Mutation,
    readonly sockets: Sockets,
  ) {
    this.changesRecord = definition.name === "notation/resource-state-v2";
    this.takesLock = Boolean(nextState?.lease ?? nextState?.holder);
    this.name = this.changesRecord
      ? `${nextState ? "write" : "remove"} ${decodeURIComponent(id)}`
      : this.takesLock
        ? "lock"
        : definition.name === "notation/deployment-target"
          ? "target"
          : "unlock";
  }

  async send(): Promise<void> {
    const answer = new Promise<string>((resolve) =>
      this.#waiting.push(resolve),
    );
    this.sockets.coordinator.send(this.text);
    this.#answers.push(await answer);
  }

  answer(): void {
    for (const text of this.#answers.splice(0)) this.sockets.cli.send(text);
  }

  /** Takes an answer from the coordinator, if `send` waits for one. */
  receive(text: string, reply: { ok: boolean; value?: string }): boolean {
    const committed =
      reply.ok && JSON.parse(reply.value!).status === "committed";
    this.result ??= committed ? "committed" : "refused";
    const resolve = this.#waiting.shift();
    resolve?.(text);
    return resolve !== undefined;
  }
}

type Reply = { status: number; body: string };

/** A write of the Blood engine. */
class PostWrite implements StateWrite {
  result: StateWrite["result"];
  readonly changesRecord: boolean;
  readonly takesLock: boolean;
  readonly name: string;
  #reply: Reply | undefined;

  constructor(
    { op, id }: { op: string; id?: string },
    private readonly post: () => Promise<Reply>,
    private readonly respond: (reply: Reply) => void,
  ) {
    this.changesRecord = op === "write" || op === "remove";
    this.takesLock = op === "lock" || op === "renew";
    this.name = this.changesRecord ? `${op} inventory:dev:${id}` : op;
  }

  async send(): Promise<void> {
    this.#reply = await this.post();
    this.result ??= this.#reply.status === 200 ? "committed" : "refused";
  }

  answer(): void {
    this.respond(this.#reply!);
  }
}

/** Stands between the CLIs of one machine and the coordinator. */
export class StateProxy {
  route: Route = deliver;
  /** Answers as a coordinator that doesn't check the lock. */
  old = false;
  /** Answers as a coordinator that doesn't return the AWS target. */
  omitsTarget = false;
  /** The fake Cloudflare account supplies the binding values of the serving version. */
  serving?: () => { id: string; token: string; old?: boolean };
  afterRecords?: () => void;
  /** Every write once, in the order in which the CLI first sent them. */
  readonly writes: StateWrite[] = [];
  /** Every Blood request, counting delete intents separately from other writes. */
  readonly posts: string[] = [];
  #server: Server;
  #sockets = new WebSocketServer({ noServer: true });
  #target: string;
  #calls = new Map<string, SocketWrite>();
  #bodies = new Set<string>();
  #open = new Set<Duplex>();
  /** Goes on with the requests that came while the machine was asleep. */
  #held: (() => void)[] | undefined;

  private constructor(server: Server, target: string) {
    this.#server = server;
    this.#target = target;
    server.on("connection", (socket) => {
      this.#open.add(socket);
      socket.on("close", () => this.#open.delete(socket));
    });
    server.on("upgrade", (request, socket, head) => {
      if (this.old) return void socket.destroy();
      this.#sockets.handleUpgrade(request, socket, head, (cli) =>
        this.#whenAwake(() => this.#connect(cli, request)),
      );
    });
    server.on("request", (request, response) =>
      this.#whenAwake(() => void this.#request(request, response)),
    );
  }

  static async start(target: string): Promise<StateProxy> {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return new StateProxy(server, target);
  }

  async stop(): Promise<void> {
    this.drop();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** Cuts every connection. The CLI then connects again. */
  drop(): void {
    for (const socket of this.#open) socket.destroy();
  }

  /** Cuts every connection, and keeps the new ones waiting until `wake`. */
  sleep(): void {
    this.#held ??= [];
    this.drop();
  }

  /** Resolves when a CLI that keeps a connection open is connected again. */
  async wake(): Promise<void> {
    const held = this.#held!;
    this.#held = undefined;
    const connected = this.#calls.size
      ? once(this.#server, "greeted")
      : undefined;
    for (const goOn of held) goOn();
    await connected;
  }

  #whenAwake(goOn: () => void): void {
    if (this.#held) this.#held.push(goOn);
    else goOn();
  }

  /** The same request at the project's own object. */
  #address(request: IncomingMessage): string {
    return this.#target + request.url!.replace(/^\/[^/?]*/, "");
  }

  #connect(cli: WebSocket, request: IncomingMessage): void {
    if (cli.readyState !== WebSocket.OPEN) return;
    const { authorization } = request.headers;
    const coordinator = new WebSocket(this.#address(request), {
      headers: { authorization },
    });
    // A socket that is cut while it opens gives an error before it closes.
    for (const socket of [cli, coordinator]) socket.on("error", () => {});
    cli.on("close", () => coordinator.terminate());
    coordinator.on("close", () => cli.terminate());
    cli.on("message", (data) => this.#fromCli(String(data), cli, coordinator));
    coordinator.on("message", (data) =>
      this.#fromCoordinator(String(data), cli),
    );
  }

  #fromCli(text: string, cli: WebSocket, coordinator: WebSocket): void {
    const call = text.startsWith("{") ? JSON.parse(text) : {};
    if (
      !/^commitStore(Mutation|Deletion)$/.test(call.method) ||
      this.#calls.has(call.id)
    ) {
      coordinator.send(text);
      return;
    }
    const [mutation] = JSON.parse(call.args);
    const write = new SocketWrite(text, mutation, { cli, coordinator });
    this.#calls.set(call.id, write);
    this.writes.push(write);
    void this.route(write, this);
  }

  #fromCoordinator(text: string, cli: WebSocket): void {
    const message = text.startsWith("{") ? JSON.parse(text) : {};
    if (message.type === "reply") {
      const write = this.#calls.get(message.id);
      if (write?.receive(text, message.reply)) return;
    }
    cli.send(text);
    if (message.type === "hello") this.#server.emit("greeted");
  }

  async #request(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    let body = "";
    try {
      for await (const part of request) body += part;
    } catch {
      // `drop` cut the connection before the CLI had sent everything.
      return;
    }
    let { authorization = "" } = request.headers;
    const serving = this.serving?.();
    if (serving) {
      // Each test has its own deployed token. The shared workerd uses a fixed test token.
      if (authorization === `Bearer ${serving.token}`) {
        authorization = `Bearer ${token}`;
      } else {
        authorization = "Bearer wrong-token";
      }
      if (request.url === "/health") {
        const health = await fetch(
          new URL("/health", this.#target.replace("ws:", "http:")),
          {
            headers: { authorization },
          },
        );
        response
          .writeHead(health.status, { "x-state-version": serving.id })
          .end();
        return;
      }
    }
    const forward = async (): Promise<Reply> => {
      if (this.old || serving?.old) return { status: 426, body: "" };
      const url = this.#address(request).replace("ws:", "http:");
      const reply = await fetch(url, {
        method: request.method,
        headers: { authorization },
        body: body || undefined,
      });
      const text = await reply.text();
      if (!this.omitsTarget) return { status: reply.status, body: text };
      const { target: _, ...older } = JSON.parse(text);
      return { status: reply.status, body: JSON.stringify(older) };
    };
    const respond = (reply: Reply) =>
      response.writeHead(reply.status).end(reply.body);

    const operation = body ? JSON.parse(body) : {};
    this.posts.push(
      operation.op === "write" && JSON.parse(operation.state).pendingDelete
        ? "pendingDelete"
        : operation.op,
    );
    if (!operation.op || operation.op === "records" || this.#bodies.has(body)) {
      const reply = await forward();
      if (operation.op === "records") {
        this.afterRecords?.();
      }
      respond(reply);
      return;
    }
    this.#bodies.add(body);
    const write = new PostWrite(operation, forward, respond);
    this.writes.push(write);
    await this.route(write, this);
  }
}
