import { kv } from "@notation/cloudflare/resources";
import { deployment } from "@notation/core";

/** A namespace with the title that this team uses. */
// @ts-expect-error The type of a built-in class has abstract members.
class Store extends kv.KVNamespace {
  constructor(name: string) {
    const { app, stage } = deployment();
    super(`store:${name}`, { config: { Title: `${app}--${stage}--${name}` } });
  }

  get namespaceId() {
    return this.outputRef("NamespaceId");
  }
}

export const [carts, prices, receipts, sessions] = [
  "carts",
  "prices",
  "receipts",
  "sessions",
].map((name) => new Store(name));

export const settings = new kv.KVJsonValue("settings", {
  config: { Key: "settings" },
  dependencies: { namespace: carts },
});
settings.contribute({ Value: { prices: prices.namespaceId } });
// This function reads the output of a resource that it doesn't declare.
settings.contribute(
  () => ({
    Value: {
      receipts:
        (receipts.output as { NamespaceId?: string } | null)?.NamespaceId ?? "",
    },
  }),
  { deps: {} },
);
