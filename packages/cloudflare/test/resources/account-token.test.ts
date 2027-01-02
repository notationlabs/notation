import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OutputRef,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { decideDriftAction } from "@notation/reconciler";
import { clearSecretValues } from "@notation/utils";
import {
  AccountToken,
  sortedCondition,
  sortedPolicies,
} from "src/resources/tokens";

type Call = { method: string; url: URL; body: unknown };
let calls: Call[];

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      method: init?.method ?? "GET",
      url: new URL(String(url)),
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    };
    calls.push(call);
    return respond(call);
  });
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const TOKENS = "/client/v4/accounts/acc/tokens";
const VALUE = "token-value-sentinel";

const policy = (permissionGroups: string[], resources = ACCOUNT) => ({
  effect: "allow" as const,
  permissionGroups,
  resources,
});

const ACCOUNT = { "com.cloudflare.api.account.acc": "*" };
const ZONES = {
  "com.cloudflare.api.account.acc": {
    "com.cloudflare.api.account.zone.*": "*",
  },
};

const policies = [policy(["Workers Scripts Write"])];

const params = {
  AccountId: "acc",
  Name: "shop--dev--deploy",
  Policies: [policy(["g1"])],
};

const key = { AccountId: "acc", TokenId: "t1" };

const tokenWith = (Policies: ReturnType<typeof policy>[]) =>
  new AccountToken("token:deploy", {
    config: { Policies },
  });

const token = tokenWith(policies);

const LOGS_WRITE = [
  {
    id: "g-account",
    name: "Logs Write",
    scopes: ["com.cloudflare.api.account"],
    is_selectable: true,
  },
  {
    id: "g-zone",
    name: "Logs Write",
    scopes: ["com.cloudflare.api.account.zone"],
    is_selectable: true,
  },
];

// A token as GET answers it, with the policies of `params`.
const readAnswer = (fields: Record<string, unknown> = {}) => ({
  id: "t1",
  name: params.Name,
  status: "active",
  policies: [
    {
      id: "p1",
      effect: "allow",
      permission_groups: [{ id: "g1", name: "Workers Scripts Write" }],
      resources: ACCOUNT,
    },
  ],
  ...fields,
});

type Routes = {
  groups?: (name: string) => Response;
  updateToken?: () => Response;
  createToken?: () => Response;
  getToken?: () => Response;
  deleteToken?: () => Response;
  rollToken?: () => Response;
};

function route(routes: Routes) {
  mockFetch((call) => {
    const path = call.url.pathname;
    if (path === `${TOKENS}/permission_groups`) {
      return (
        routes.groups ??
        (() =>
          ok([
            {
              id: "g1",
              name: "Workers Scripts Write",
              scopes: ["com.cloudflare.api.account"],
              is_selectable: true,
            },
          ]))
      )(call.url.searchParams.get("name")!);
    }
    if (path === TOKENS && call.method === "POST") {
      return (routes.createToken ?? (() => ok({ id: "t1", value: VALUE })))();
    }
    if (path.startsWith(`${TOKENS}/`) && call.method === "GET") {
      return (routes.getToken ?? (() => ok(readAnswer())))();
    }
    if (path.startsWith(`${TOKENS}/`) && call.method === "DELETE") {
      return (routes.deleteToken ?? (() => ok()))();
    }
    if (path.endsWith("/value") && call.method === "PUT") {
      return (routes.rollToken ?? (() => ok("rolled-value")))();
    }
    if (path.startsWith(`${TOKENS}/`) && call.method === "PUT") {
      return (routes.updateToken ?? (() => ok(readAnswer())))();
    }
    return ok();
  });
}

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  clearSecretValues();
});

describe("AccountToken", () => {
  it("reports no data loss because the app receives the replacement token", () => {
    expect(AccountToken.deletes).toBe(false);
  });

  it("creates the token with its permission groups by ID, and returns its value as a credential", async () => {
    route({});

    await expect(token.create(params)).resolves.toEqual({
      TokenId: "t1",
      Value: VALUE,
    });

    expect(calls.find((c) => c.url.pathname === TOKENS)).toMatchObject({
      method: "POST",
      body: {
        name: "shop--dev--deploy",
        policies: [
          {
            effect: "allow",
            permission_groups: [{ id: "g1" }],
            resources: { "com.cloudflare.api.account.acc": "*" },
          },
        ],
      },
    });
  });

  it("rolls the token, and returns its new value", async () => {
    route({});

    await expect(token.rotate!.Value!(key, {} as any)).resolves.toBe(
      "rolled-value",
    );
    expect(calls.at(-1)).toMatchObject({ method: "PUT" });
    expect(calls.at(-1)!.url.pathname).toBe(`${TOKENS}/t1/value`);
  });

  it("holds no value in the output refs that a secret takes", () => {
    expect(token.credentials.Value).toBeInstanceOf(OutputRef);
  });

  describe("permission groups", () => {
    it("replaces each name with the group's ID, and sorts the groups", async () => {
      route({
        groups: (name) =>
          ok([
            {
              id: name === "Workers Scripts Write" ? "g2" : "g1",
              name,
              scopes: ["com.cloudflare.api.account"],
              is_selectable: true,
            },
          ]),
      });

      const params = await tokenWith([
        policy(["Workers Scripts Write", "Account Settings Read"]),
      ]).getParams();

      expect(params.Policies).toEqual([policy(["g1", "g2"])]);
      expect(calls.map((c) => c.url.searchParams.get("name")).sort()).toEqual([
        "Account Settings Read",
        "Workers Scripts Write",
      ]);
    });

    it("fails for a group that a token can't be granted, before it calls Cloudflare to create", async () => {
      route({
        groups: (name) =>
          ok([
            {
              id: "g1",
              name,
              scopes: ["com.cloudflare.api.account"],
              is_selectable: false,
            },
          ]),
      });

      await expect(token.getParams()).rejects.toThrow(
        `Cloudflare doesn't let a token that the API creates be granted the API token permission group "Workers Scripts Write". Remove it from the token's policies.`,
      );
      expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    });

    // The `name` filter matches exactly, so Cloudflare answers no group.
    it("fails for a name that Cloudflare doesn't have", async () => {
      route({ groups: () => ok([]) });

      await expect(token.getParams()).rejects.toThrow(
        `Cloudflare has no API token permission group named "Workers Scripts Write".`,
      );
    });

    it("picks the group of a shared name by the scope of the resources", async () => {
      route({ groups: () => ok(LOGS_WRITE) });

      const account = await tokenWith([policy(["Logs Write"])]).getParams();
      const zones = await tokenWith([
        policy(["Logs Write"], ZONES as any),
      ]).getParams();

      expect(account.Policies[0]!.permissionGroups).toEqual(["g-account"]);
      expect(zones.Policies[0]!.permissionGroups).toEqual(["g-zone"]);
    });

    it("lists the groups of a shared name that the scope doesn't pick", async () => {
      route({ groups: () => ok(LOGS_WRITE) });
      const both = { ...ACCOUNT, "com.cloudflare.api.account.zone.z1": "*" };

      await expect(
        tokenWith([policy(["Logs Write"], both)]).getParams(),
      ).rejects.toThrow(
        `More than one API token permission group is named "Logs Write", and the scope of the policy's resources doesn't pick one: g-account (com.cloudflare.api.account), g-zone (com.cloudflare.api.account.zone). Give each scope its own policy.`,
      );
    });

    it("names the permission that deploy's token needs after a 403", async () => {
      route({
        groups: () =>
          fail(403, 9109, "Unauthorized to access requested resource"),
      });

      await expect(token.getParams()).rejects.toThrow(
        "Unauthorized to access requested resource. The API token in CLOUDFLARE_API_TOKEN needs the Account API Tokens: Edit permission",
      );
    });
  });

  it("reports a create whose response was a server error as unknown", async () => {
    route({ createToken: () => fail(502, 0, "bad gateway") });

    await expect(token.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  // Cloudflare doesn't keep token names unique, so a token with the name
  // may not be the token that the create made.
  it("lists and deletes no token after a create with an unknown outcome, and names the token in the error", async () => {
    route({ createToken: () => fail(502, 0, "bad gateway") });

    const error = await token.create(params).catch((error) => error);

    expect(error).toBeInstanceOf(ResourceCreationUnknownError);
    expect(error.message).toContain(`"${params.Name}"`);
    expect(error.message).toContain("bad gateway");
    expect(token.find).toBeUndefined();
    expect(calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("reads the name, and the policies by group ID", async () => {
    route({});

    await expect(token.read!(key)).resolves.toEqual({
      ...key,
      Name: params.Name,
      Policies: params.Policies,
      Condition: {},
    });
  });

  it("fails the read of resources that aren't a map of `*` or of maps", async () => {
    route({
      getToken: () =>
        ok(
          readAnswer({
            policies: [
              {
                id: "p1",
                effect: "allow",
                permission_groups: [
                  { id: "g1", name: "Workers Scripts Write" },
                ],
                resources: { "com.cloudflare.api.account.acc": 1 },
              },
            ],
          }),
        ),
    });

    await expect(token.read!(key)).rejects.toThrow();
  });

  it("reads a missing token as not found", async () => {
    route({ getToken: () => fail(404, 1003, "token not found") });

    await expect(token.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("updates the token's policies in place", async () => {
    route({});

    await token.update!(key, params, params, {} as any);

    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      body: {
        name: params.Name,
        policies: [{ permission_groups: [{ id: "g1" }] }],
      },
    });
    expect(calls.at(-1)!.url.pathname).toBe(`${TOKENS}/t1`);
  });

  it("renames the token in place", async () => {
    route({});

    const renamed = { ...params, Name: "shop--prod--deploy" };
    await token.update!(key, renamed, renamed, {} as any);

    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      `PUT ${TOKENS}/t1`,
    ]);
    expect(calls[0]!.body).toMatchObject({ name: "shop--prod--deploy" });
  });

  it("updates a token renamed in the dashboard back to its name", async () => {
    route({ getToken: () => ok(readAnswer({ name: "renamed" })) });

    const action = decideDriftAction({
      resource: token,
      params,
      driftRead: {
        kind: "present",
        output: await token.read!(key),
        invalidFields: [],
      },
    });

    expect(action).toMatchObject({
      decision: "drift-update",
      patch: { Name: params.Name },
    });
  });

  // A rename to only whitespace in the dashboard reads as a null name
  // (blueprint 2.4.0), which the read warns is invalid.
  it("updates a token whose name reads as null back to its name", async () => {
    route({ getToken: () => ok(readAnswer({ name: null })) });

    const output = await token.read!(key);
    expect(output).toMatchObject({ Name: null });
    const action = decideDriftAction({
      resource: token,
      params,
      driftRead: { kind: "present", output, invalidFields: ["Name"] },
    });

    expect(action).toMatchObject({
      decision: "drift-update",
      patch: { Name: params.Name },
    });
  });

  it("refuses a name that is only whitespace, which Cloudflare doesn't keep", async () => {
    const validate = (value: unknown) =>
      token.schema.Name.value["~standard"].validate(value);

    expect((await validate(" \t ")).issues?.[0]?.message).toBe(
      "Give the token a name that isn't only whitespace",
    );
    expect((await validate(" shop ")).issues).toBeUndefined();
  });

  it("refuses to create a token whose ExpiresOn has passed, before it calls Cloudflare", async () => {
    route({});

    await expect(
      token.create({ ...params, ExpiresOn: "2020-01-01T00:00:00Z" }),
    ).rejects.toThrow(
      "ExpiresOn is 2020-01-01T00:00:00Z, which has passed. Cloudflare would create the API token already expired. Set ExpiresOn to a time in the future, or remove it.",
    );
    expect(calls).toEqual([]);
  });

  it("refuses to create a token that maps a resource to an empty map, before it calls Cloudflare", async () => {
    route({});

    await expect(
      token.create({
        ...params,
        Policies: [
          policy(["g1"], { "com.cloudflare.api.account.acc": {} } as any),
        ],
      }),
    ).rejects.toThrow(
      `A policy maps the resource "com.cloudflare.api.account.acc" to an empty map.`,
    );
    expect(calls).toEqual([]);
  });

  // Cloudflare refuses such an update, but applies its other changes, such as
  // a new name (blueprint 2.9.4, `policies[].resources`).
  it("refuses to update a token that maps a resource to an empty map, before it calls Cloudflare", async () => {
    route({});
    const changed = {
      ...params,
      Name: "shop--prod--deploy",
      Policies: [
        policy(["g1"], { "com.cloudflare.api.account.acc": {} } as any),
      ],
    };

    await expect(
      token.update!(key, changed, changed, {} as any),
    ).rejects.toThrow(
      `A policy maps the resource "com.cloudflare.api.account.acc" to an empty map.`,
    );
    expect(calls).toEqual([]);
  });

  it("fails a create that Cloudflare refuses with its error", async () => {
    route({
      createToken: () => fail(400, 1001, 'invalid CIDR: "192.0.2.1"'),
    });

    const error = await token.create(params).catch((error) => error);

    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error.message).toContain('invalid CIDR: "192.0.2.1"');
  });

  it("names the permission that deploy's token needs when an update is refused with a 403", async () => {
    route({
      updateToken: () =>
        fail(403, 9109, "Unauthorized to access requested resource"),
    });

    await expect(token.update!(key, params, params, {} as any)).rejects.toThrow(
      "needs the Account API Tokens: Edit permission",
    );
  });

  it("deletes the token", async () => {
    route({});

    await token.delete(key, {} as any);

    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      `DELETE ${TOKENS}/t1`,
    ]);
  });

  it("deletes a token that is already gone without failing", async () => {
    route({ deleteToken: () => fail(404, 1003, "token not found") });

    await expect(token.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("fails a roll of a token that is gone", async () => {
    route({ rollToken: () => fail(404, 1003, "token not found") });

    await expect(token.rotate!.Value!(key, {} as any)).rejects.toThrow(
      "token not found",
    );
  });

  describe("drift", () => {
    const twoGroups = [
      policy(["g2", "g1"]),
      { ...policy(["g3"]), effect: "deny" as const },
    ];

    const readPolicies = (policies: typeof twoGroups) => {
      route({
        getToken: () =>
          ok(
            readAnswer({
              policies: policies.map((policy) => ({
                effect: policy.effect,
                permission_groups: policy.permissionGroups.map((id) => ({
                  id,
                })),
                resources: policy.resources,
              })),
            }),
          ),
      });
      return token.read!(key);
    };

    it("doesn't see the order of the policies and their groups as a change", async () => {
      const reversed = [...twoGroups].reverse().map((policy) => ({
        ...policy,
        permissionGroups: [...policy.permissionGroups].reverse(),
      }));
      const action = decideDriftAction({
        resource: token,
        params: { ...params, Policies: sortedPolicies(twoGroups) },
        driftRead: {
          kind: "present",
          output: await readPolicies(reversed),
          invalidFields: [],
        },
      });

      expect(action).toMatchObject({ decision: "noop" });
    });

    it("updates policies changed in the dashboard back to the declaration", async () => {
      const action = decideDriftAction({
        resource: token,
        params: { ...params, Policies: sortedPolicies(twoGroups) },
        driftRead: {
          kind: "present",
          output: await readPolicies([twoGroups[0]!]),
          invalidFields: [],
        },
      });

      expect(action).toMatchObject({ decision: "drift-update" });
    });
  });

  describe("condition and times", () => {
    const RANGES = ["198.51.100.0/24", "192.0.2.0/24"];

    const tokenWithConfig = (config: Record<string, unknown>) =>
      new AccountToken("token:deploy", {
        config: { Policies: policies, ...config },
      });

    // A resource that has deployed, with outputs for the token's config to use.
    const source = {
      id: "source",
      schema: {},
      output: {
        Range: "203.0.113.0/24",
        Condition: { requestIp: { notIn: ["203.0.113.0/24", "192.0.2.0/24"] } },
      },
    } as any;
    const outputRef = (name: string) => new OutputRef(source, [name]) as any;

    const readToken = (fields: Record<string, unknown>) => {
      route({
        getToken: () => ok(readAnswer(fields)),
      });
      return token.read!(key);
    };

    it("creates the token with its IP ranges and times", async () => {
      route({});

      await token.create({
        ...params,
        Condition: { requestIp: { in: RANGES, notIn: ["192.0.2.1/32"] } },
        ExpiresOn: "2099-01-01T00:00:00Z",
        NotBefore: "2026-12-01T00:00:00Z",
      });

      expect(calls.find((c) => c.url.pathname === TOKENS)!.body).toMatchObject({
        condition: { request_ip: { in: RANGES, not_in: ["192.0.2.1/32"] } },
        expires_on: "2099-01-01T00:00:00Z",
        not_before: "2026-12-01T00:00:00Z",
      });
    });

    it("sorts the IP ranges, and drops the milliseconds from the times", async () => {
      route({});

      await expect(
        tokenWithConfig({
          Condition: { requestIp: { in: RANGES } },
          ExpiresOn: "2099-01-01T00:00:00.500Z",
          NotBefore: "2026-01-01T00:00:00Z",
        }).getParams(),
      ).resolves.toMatchObject({
        Condition: { requestIp: { in: [...RANGES].sort() } },
        ExpiresOn: "2099-01-01T00:00:00Z",
        NotBefore: "2026-01-01T00:00:00Z",
      });
    });

    it("rejects a time that is not in UTC", () => {
      expect(() =>
        tokenWithConfig({ ExpiresOn: "2099-01-01T00:00:00+01:00" }),
      ).toThrow("Use an ISO 8601 time in UTC");
    });

    it("rejects a date that doesn't exist", () => {
      expect(() =>
        tokenWithConfig({ ExpiresOn: "2099-02-30T00:00:00Z" }),
      ).toThrow("Use a date and time that exist");
    });

    it("fills in a condition and an IP range that are output refs, and sorts the ranges", async () => {
      route({});

      await expect(
        tokenWithConfig({ Condition: outputRef("Condition") }).getParams(),
      ).resolves.toMatchObject({
        Condition: { requestIp: { notIn: ["192.0.2.0/24", "203.0.113.0/24"] } },
      });
      await expect(
        tokenWithConfig({
          Condition: { requestIp: { in: [outputRef("Range"), RANGES[0]] } },
        }).getParams(),
      ).resolves.toMatchObject({
        Condition: { requestIp: { in: ["198.51.100.0/24", "203.0.113.0/24"] } },
      });
    });

    // Cloudflare returns a time as it was sent, so the read keeps it.
    it("reads the IP ranges in the form of the config, and the times as Cloudflare returns them", async () => {
      await expect(
        readToken({
          condition: { request_ip: { in: RANGES, not_in: [] } },
          expires_on: "2099-01-01T00:00:00Z",
        }),
      ).resolves.toEqual({
        ...key,
        Name: params.Name,
        Policies: params.Policies,
        Condition: { requestIp: { in: [...RANGES].sort() } },
        ExpiresOn: "2099-01-01T00:00:00Z",
      });
    });

    // An empty list doesn't restrict the token, as no condition doesn't.
    it("sends no condition for empty IP lists, and sees no drift for them", async () => {
      route({});

      const derived = await tokenWithConfig({
        Condition: { requestIp: { in: [], notIn: [] } },
      }).getParams();
      expect(derived.Condition).toBeUndefined();

      const action = decideDriftAction({
        resource: token,
        params,
        driftRead: {
          kind: "present",
          output: await readToken({
            condition: { request_ip: { in: [], not_in: [] } },
          }),
          invalidFields: [],
        },
      });
      expect(action).toMatchObject({ decision: "noop" });
    });

    it("sees no drift when neither the config nor the token has a condition", async () => {
      const action = decideDriftAction({
        resource: token,
        params,
        driftRead: {
          kind: "present",
          output: await readToken({}),
          invalidFields: [],
        },
      });

      expect(action).toMatchObject({ decision: "noop" });
    });

    it("updates the token when its IP ranges were removed in the dashboard", async () => {
      const Condition = sortedCondition({ requestIp: { in: RANGES } });
      const action = decideDriftAction({
        resource: token,
        params: { ...params, Condition },
        driftRead: {
          kind: "present",
          output: await readToken({ condition: {} }),
          invalidFields: [],
        },
      });

      expect(action).toMatchObject({
        decision: "drift-update",
        patch: { Condition },
      });
    });

    it("sends an empty condition and null times when the config no longer sets them", async () => {
      route({});
      const removed = {
        Condition: undefined,
        ExpiresOn: undefined,
        NotBefore: undefined,
      };

      const last = {
        Condition: { requestIp: { in: RANGES } },
        ExpiresOn: "2031-01-01T00:00:00Z",
        NotBefore: "2026-01-01T00:00:00Z",
      };

      await token.update!(key, removed as any, params, last as any);

      expect(calls.at(-1)!.body).toMatchObject({
        condition: {},
        expires_on: null,
        not_before: null,
      });
    });

    // Cloudflare keeps what a PUT leaves out.
    it("sends neither the policies nor the limits if only the name changes", async () => {
      route({});

      await token.update!(key, { Name: "new" } as any, params, {} as any);

      const body = calls.at(-1)!.body as object;
      for (const name of [
        "policies",
        "condition",
        "expires_on",
        "not_before",
      ]) {
        expect(body).not.toHaveProperty(name);
      }
    });
  });
});
