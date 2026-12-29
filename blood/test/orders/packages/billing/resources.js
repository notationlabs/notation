// The provider package of a team, for the test's billing service.
import { defineResource, ResourceNotFoundError } from "@notation/resource";
import * as v from "valibot";

const provider = "@acme/billing/resources";

async function call(method, path, body) {
  const response = await fetch(`${process.env.BILLING_URL}/${path}`, {
    method,
    body: body && JSON.stringify(body),
  });
  if (response.status === 404) throw new ResourceNotFoundError(path);
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

const id = {
  propertyType: "computed",
  presence: "required",
  primaryKey: true,
  value: v.string(),
};
const param = (value, options) => ({
  propertyType: "param",
  presence: "required",
  value,
  ...options,
});

const operations = (collection) => ({
  create: async (params) => {
    const { id } = await call("POST", collection, params);
    return { id };
  },
  read: ({ id }) => call("GET", `${collection}/${id}`),
  update: ({ id }, _patch, params) =>
    call("PUT", `${collection}/${id}`, params),
  delete: async ({ id }) => {
    await call("DELETE", `${collection}/${id}`);
  },
});

export const Account = defineResource({
  type: "acme/billing/Account",
  provider,
})
  .defineSchema({
    id,
    name: param(v.string(), { immutable: true }),
    archive: param(v.string()),
  })
  .defineOperations(operations("accounts"));

export const Plan = defineResource({ type: "acme/billing/Plan", provider })
  .defineSchema({
    id,
    name: param(v.string(), { immutable: true }),
    price: param(v.number()),
  })
  .defineOperations({
    ...operations("plans"),
    rejectChange: (previous, desired) =>
      !desired && previous.name === "enterprise"
        ? "Customers still use the enterprise plan"
        : undefined,
  });

export const Subscription = defineResource({
  type: "acme/billing/Subscription",
  provider,
})
  .defineSchema({
    id,
    accountId: param(v.string(), { immutable: true }),
    planId: param(v.string(), { immutable: true }),
    seats: param(v.number()),
  })
  .defineOperations(operations("subscriptions"))
  .requireDependencies()
  .deriveParams(({ deps }) => ({
    accountId: deps.account.output.id,
    planId: deps.plan.output.id,
  }));
