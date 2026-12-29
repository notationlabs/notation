import { Account, Plan, Subscription } from "@acme/billing/resources";
import { ResourceGroup } from "@notation/resource";
import { receipts, settings } from "./stores.ts";

const account = new Account("account", {
  config: { name: "acme", archive: receipts.namespaceId },
});
settings.dependOn(account);

/** A plan that the account subscribes to. */
class Offer extends ResourceGroup<{ price: number }> {
  constructor(name: string, price: number) {
    super("acme/billing/Offer", name, { price });
    const plan = this.add(
      new Plan(`plan:${name}`, { config: { name, price } }),
    );
    this.add(
      new Subscription(`subscription:${name}`, {
        config: { seats: 5 },
        dependencies: { account, plan },
      }),
    );
  }
}

["free", "starter", "team", "business", "enterprise", "partner"].map(
  (name, index) => new Offer(name, index * 10),
);
