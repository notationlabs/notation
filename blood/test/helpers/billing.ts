import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

type Item = Record<string, unknown> & { id: string };

/** The service that the custom classes of the orders app manage. */
export class Billing implements AsyncDisposable {
  readonly items = new Map<string, Item>();
  /** How long each request takes, in milliseconds. */
  delay = 0;
  requests: string[] = [];
  /** The most requests that were open at the same time. */
  peak = 0;
  #open = 0;
  #ids = 0;
  readonly #server: Server;

  private constructor() {
    this.#server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const path = request.url!.slice(1);
      this.requests.push(`${request.method} ${path}`);
      this.peak = Math.max(this.peak, ++this.#open);
      await new Promise((resolve) => setTimeout(resolve, this.delay));
      this.#open--;
      const body = Buffer.concat(chunks).toString();
      const item = this.#answer(request.method!, path, body);
      response.writeHead(item ? 200 : 404).end(JSON.stringify(item ?? null));
    });
  }

  static async start(): Promise<Billing> {
    const billing = new Billing();
    await new Promise<void>((resolve) =>
      billing.#server.listen(0, "127.0.0.1", resolve),
    );
    return billing;
  }

  get url(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  reset(): void {
    this.requests = [];
    this.peak = 0;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #answer(method: string, path: string, body: string): Item | undefined {
    if (method === "POST") {
      const item = { ...JSON.parse(body), id: `${path}-${++this.#ids}` };
      this.items.set(`${path}/${item.id}`, item);
      return item;
    }
    const item = this.items.get(path);
    if (item && method === "PUT") Object.assign(item, JSON.parse(body));
    if (method === "DELETE") this.items.delete(path);
    return item;
  }
}
