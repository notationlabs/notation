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
  deletes: false,
})
  .defineSchema({
    id,
    name: param(v.string(), { immutable: true }),
    archive: param(v.string()),
  })
  .defineOperations(operations("accounts"));

export const Plan = defineResource({
  type: "acme/billing/Plan",
  provider,
  deletes: false,
})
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
  deletes: false,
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

// The service uses JSON. Record which values the class actually received
// before JSON can drop an undefined member or turn it into null.
function rateBody({ name, price, links, detail, note }) {
  return {
    name,
    price,
    links,
    note: note ?? null,
    detail: JSON.stringify(detail, (_, value) =>
      value === undefined ? "unset" : value,
    ),
  };
}

export const Rate = defineResource({
  type: "acme/billing/Rate",
  provider,
  deletes: false,
})
  .defineSchema({
    id,
    name: param(v.string(), { immutable: true }),
    price: param(v.number()),
    links: param(v.array(v.string())),
    detail: param(v.unknown()),
    note: param(v.string(), { presence: "optional" }),
    summary: {
      propertyType: "computed",
      presence: "required",
      value: v.unknown(),
    },
  })
  .defineOperations({
    ...operations("rates"),
    create: async (params) => {
      const { id } = await call("POST", "rates", rateBody(params));
      return { id };
    },
    update: ({ id }, _patch, params) =>
      call("PUT", `rates/${id}`, rateBody(params)),
    read: async ({ id }) => {
      const { name, price, links } = await call("GET", `rates/${id}`);
      return { id, name, price, links, summary: { price, missing: undefined } };
    },
  });
