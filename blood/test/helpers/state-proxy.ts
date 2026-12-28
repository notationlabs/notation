import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";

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
export class StateWrite {
  /** What the coordinator answered first, such as `committed`. */
  result: string | undefined;
  #waiting: ((answer: string) => void)[] = [];
  #answers: string[] = [];

  constructor(
    readonly text: string,
    readonly mutation: Mutation,
    readonly sockets: Sockets,
  ) {}

  get changesRecord(): boolean {
    return this.mutation.definition.name === "notation/resource-state";
  }

  get takesLock(): boolean {
    return Boolean(this.mutation.nextState?.holder);
  }

  get name(): string {
    const { id, nextState } = this.mutation;
    if (!this.changesRecord) return this.takesLock ? "lock" : "unlock";
    return `${nextState ? "write" : "remove"} ${decodeURIComponent(id)}`;
  }

  /** Passes the write to the coordinator and waits for its answer. */
  async send(): Promise<void> {
    const answer = new Promise<string>((resolve) =>
      this.#waiting.push(resolve),
    );
    this.sockets.coordinator.send(this.text);
    this.#answers.push(await answer);
  }

  /** Passes the coordinator's answers to the CLI. */
  answer(): void {
    for (const text of this.#answers.splice(0)) this.sockets.cli.send(text);
  }

  /** Takes an answer from the coordinator, if `send` waits for one. */
  receive(text: string, reply: { ok: boolean; value?: string }): boolean {
    this.result ??= reply.ok ? JSON.parse(reply.value!).status : "refused";
    const resolve = this.#waiting.shift();
    resolve?.(text);
    return resolve !== undefined;
  }
}

/** Stands between the CLIs of one machine and the coordinator. */
export class StateProxy {
  route: Route = deliver;
  /** Every write once, in the order in which the CLI first sent them. */
  readonly writes: StateWrite[] = [];
  #server: WebSocketServer;
  #target: string;
  #calls = new Map<string, StateWrite>();
  #open = new Set<WebSocket>();
  /** Opens the connections that came while the machine was asleep. */
  #held: (() => void)[] | undefined;

  private constructor(server: WebSocketServer, target: string) {
    this.#server = server;
    this.#target = target;
    server.on("connection", (cli, request) => {
      this.#track(cli);
      const { authorization } = request.headers;
      const connect = () => this.#connect(cli, authorization!);
      if (this.#held) this.#held.push(connect);
      else connect();
    });
  }

  static async start(target: string): Promise<StateProxy> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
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
    for (const socket of this.#open) socket.terminate();
  }

  /** Cuts every connection, and keeps the new ones waiting until `wake`. */
  sleep(): void {
    this.#held ??= [];
    this.drop();
  }

  /** Resolves when a CLI is connected again. */
  async wake(): Promise<void> {
    const held = this.#held!;
    this.#held = undefined;
    const connected = once(this.#server, "greeted");
    for (const connect of held) connect();
    await connected;
  }

  #track(socket: WebSocket): void {
    this.#open.add(socket);
    socket.on("close", () => this.#open.delete(socket));
    // A socket that is cut while it opens gives an error before it closes.
    socket.on("error", () => {});
  }

  #connect(cli: WebSocket, authorization: string): void {
    if (cli.readyState !== WebSocket.OPEN) return;
    const coordinator = new WebSocket(`${this.#target}?protocol=1`, {
      headers: { authorization },
    });
    this.#track(coordinator);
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
    const write = new StateWrite(text, mutation, { cli, coordinator });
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
}
