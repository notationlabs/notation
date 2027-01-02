import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { AccessApplication, AccessPolicy } from "src/resources/access";
import { calls, fail, mockFetch, ok } from "../mock-api";

const key = { AccountId: "acc", AppId: "a1" };
const config = {
  AppName: "Admin",
  Type: "self_hosted" as const,
  Domain: "admin.example.com",
};

const appWith = (overrides: object = {}) =>
  new AccessApplication("app:admin", { config: { ...config, ...overrides } });
const paramsOf = (overrides: object = {}) => appWith(overrides).getParams();

const stored = {
  id: "a1",
  uid: "a1",
  aud: "tag",
  name: "Admin",
  type: "self_hosted",
  domain: "admin.example.com",
  destinations: [{ type: "public", uri: "admin.example.com" }],
  self_hosted_domains: ["admin.example.com"],
  policies: [] as object[],
  session_duration: "24h",
  allowed_idps: [],
  tags: [],
  app_launcher_visible: true,
};
const linked = (id: string, precedence: number) => ({
  id,
  precedence,
  reusable: true,
});
const own = { id: "own", precedence: 2, name: "Ops", reusable: false };

const bodyOf = (index: number) => JSON.parse(calls[index]!.body as string);
const methods = () => calls.map(({ method }) => method);

/** Updates the application that Cloudflare returns as `current`. */
async function update(
  current: object,
  overrides: object = {},
  state: object = {},
) {
  mockFetch(() => ok({ ...stored, ...current }));
  const params = await paramsOf(overrides);
  await appWith().update!(key, params, params, state as never);
}

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("links the policies in their order, and returns the ID", async () => {
    mockFetch(() => ok(stored));

    const output = await appWith().create(
      await paramsOf({ Policies: ["p2", "p1"] }),
    );

    expect(output).toEqual({ AppId: "a1" });
    expect(bodyOf(0)).toEqual({
      name: "Admin",
      type: "self_hosted",
      domain: "admin.example.com",
      destinations: [{ type: "public", uri: "admin.example.com" }],
      policies: [{ id: "p2" }, { id: "p1" }],
      eager_redirect_cookie_setting: true,
    });
  });

  // Deploy takes over the resource of a `ResourceAlreadyExistsError`.
  it("refuses a hostname of another application, without taking it over", async () => {
    mockFetch(() =>
      fail(409, 11010, "access.api.error.application_already_exists"),
    );

    const error = await appWith()
      .create(await paramsOf())
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(ResourceAlreadyExistsError.is(error)).toBe(false);
    expect(String(error)).toContain(
      "already protects a destination of Admin: admin.example.com",
    );
    expect(appWith().find).toBeUndefined();
  });

  it("doesn't know the outcome when no answer arrives", async () => {
    mockFetch(() => {
      throw new TypeError("lost response");
    });

    await expect(appWith().create(await paramsOf())).rejects.toThrow(
      ResourceCreationUnknownError,
    );
  });
});

describe("read", () => {
  it("returns the reusable policies by precedence, without the app's own", async () => {
    mockFetch(() =>
      ok({ ...stored, policies: [linked("p1", 3), own, linked("p2", 1)] }),
    );

    expect(await appWith().read!(key)).toMatchObject({
      ...key,
      ...config,
      Aud: "tag",
      Policies: ["p2", "p1"],
      SessionDuration: "24h",
      CorsHeaders: {},
      SameSiteCookieAttribute: "",
      HttpOnlyCookieAttribute: true,
    });
  });

  it("returns the SAML endpoints, and not the login URL as the domain", async () => {
    mockFetch(() =>
      ok({
        ...stored,
        type: "saas",
        domain: "team.cloudflareaccess.com/cdn-cgi/access/sso/saml/x",
        destinations: undefined,
        saas_app: {
          auth_type: "saml",
          sp_entity_id: "sp",
          consumer_service_url: "https://sp.example.com/acs",
          name_id_format: "id",
          custom_attributes: [],
          sso_endpoint: "sso",
          idp_entity_id: "idp",
          public_key: "pem",
        },
      }),
    );

    expect(await appWith().read!(key)).toMatchObject({
      Domain: "",
      Destinations: [],
      SamlApp: {
        sp_entity_id: "sp",
        consumer_service_url: "https://sp.example.com/acs",
        name_id_format: "id",
      },
      SsoEndpoint: "sso",
      IdpEntityId: "idp",
      PublicKey: "pem",
    });
  });

  it("reports an application that doesn't exist", async () => {
    mockFetch(() => fail(404, 11021, "access.api.error.unknown_application"));

    await expect(appWith().read!(key)).rejects.toThrow(ResourceNotFoundError);
  });
});

describe("update", () => {
  // Cloudflare deletes an own policy that a new list leaves out.
  it("doesn't send the policies while the reusable ones match", async () => {
    await update(
      { policies: [linked("p1", 1), own] },
      { Policies: ["p1"], AppName: "New" },
    );

    expect(methods()).toEqual(["GET", "PUT"]);
    expect(bodyOf(1)).toMatchObject({ name: "New" });
    expect(bodyOf(1)).not.toHaveProperty("policies");
  });

  it.each([
    ["another order", ["p2", "p1"]],
    ["no policies", []],
  ])("replaces the list of reusable policies with %s", async (_name, ids) => {
    await update(
      { policies: [linked("p1", 1), linked("p2", 2)] },
      { Policies: ids },
      { Policies: ["p1", "p2"] },
    );

    expect(bodyOf(1).policies).toEqual(ids.map((id) => ({ id })));
  });

  it("refuses to change the list when the application has its own policies", async () => {
    await expect(
      update(
        { policies: [linked("p1", 1), own] },
        { Policies: [] },
        { Policies: ["p1"] },
      ),
    ).rejects.toThrow("also has policies of its own: Ops (own)");
    expect(methods()).toEqual(["GET"]);
  });

  it("keeps the settings that notation doesn't manage", async () => {
    const unmanaged = {
      oauth_configuration: { enabled: true },
      custom_pages: ["page"],
      mfa_config: { allowed_authenticators: ["totp"] },
      allow_authenticate_via_warp: false,
      assertion_alg: "RS256",
      use_clientless_isolation_app_launcher_url: true,
    };
    await update(unmanaged);

    expect(bodyOf(1)).toMatchObject(unmanaged);
  });

  it("refuses an application with SCIM", async () => {
    await expect(update({ scim_config: { enabled: true } })).rejects.toThrow(
      "provisions users with SCIM",
    );
    expect(methods()).toEqual(["GET"]);
  });
});

describe("delete", () => {
  it("accepts that the application is already gone", async () => {
    mockFetch(() => fail(404, 11021, "access.api.error.unknown_application"));

    await appWith().delete(key, {} as never);

    expect(methods()).toEqual(["DELETE"]);
  });

  it("tries again when Cloudflare fails to delete the certificate authority", async () => {
    mockFetch(() => fail(500, 10001, "access.api.error.internal"));

    await expect(appWith().delete(key, {} as never)).rejects.toThrow(
      ResourceOperationPendingError,
    );
  });
});

describe("the params", () => {
  it("have both the domain and the destinations, in the form of a read", async () => {
    const Destinations = [
      { type: "private", cidr: "10.0.0.0/8" },
      { type: "public", uri: "a.example.com/x" },
    ];
    expect(
      await paramsOf({
        Domain: undefined,
        Destinations,
        Tags: ["b", "a"],
        CorsHeaders: { allow_all_origins: true, allow_credentials: false },
      }),
    ).toMatchObject({
      AccountId: "acc",
      Domain: "a.example.com/x",
      Destinations,
      Tags: ["a", "b"],
      CorsHeaders: { allow_all_origins: true },
    });
  });

  const ssh = { port: 22, protocol: "SSH", target_attributes: { a: ["b"] } };

  it.each<[string, object]>([
    [
      "The Access application Admin has the type bookmark, which can't have Policies",
      { Type: "bookmark", Domain: "https://a.example", Policies: ["p1"] },
    ],
    [
      "has the type infrastructure, which can't have Domain",
      { Type: "infrastructure", TargetCriteria: [ssh] },
    ],
    [
      "which needs TargetCriteria",
      { Type: "infrastructure", Domain: undefined },
    ],
    [
      "has the type rdp, whose TargetCriteria need the protocol RDP",
      { Type: "rdp", TargetCriteria: [ssh] },
    ],
    ["which needs SamlApp", { Type: "saas", Domain: undefined }],
    ["which needs a URL", { Type: "bookmark" }],
    ["needs a Domain or Destinations", { Domain: undefined }],
    ["It must be a hostname in lowercase", { Domain: "https://a.example" }],
    [
      "which isn't one of its public Destinations",
      { Destinations: [{ type: "public", uri: "b.example.com" }] },
    ],
    [
      "needs exactly one entry in AllowedIdps",
      { AutoRedirectToIdentity: true },
    ],
    [
      "can't have both OptionsPreflightBypass and CorsHeaders",
      {
        OptionsPreflightBypass: true,
        CorsHeaders: { allow_all_origins: true },
      },
    ],
  ])("are refused together: %s", async (message, overrides) => {
    await expect(paramsOf(overrides)).rejects.toThrow(message);
  });

  it("stay known in a plan when the ID of a policy isn't known yet", async () => {
    const policy = new AccessPolicy("policy:staff", {
      config: {
        PolicyName: "Staff",
        Decision: "allow",
        Include: [{ everyone: {} }],
      },
    });

    expect(
      await appWith({ Policies: [policy.outputRef("PolicyId")] }).planParams(),
    ).toMatchObject({
      AccountId: "acc",
      Domain: "admin.example.com",
      Destinations: [{ type: "public", uri: "admin.example.com" }],
    });
  });
});

describe("a change", () => {
  const reject = (previous: string, desired: string, context: object = {}) =>
    AccessApplication.rejectChange!(
      { Type: previous } as never,
      { Type: desired } as never,
      { replace: false, ...context } as never,
    );

  it("to or from saas, or to a new instance, is refused", () => {
    expect(reject("saas", "self_hosted")).toContain("from saas to self_hosted");
    expect(reject("self_hosted", "saas")).toContain("from self_hosted to saas");
    expect(reject("self_hosted", "rdp")).toBeUndefined();
    expect(reject("rdp", "rdp", { requested: true })).toContain(
      "doesn't replace an Access application",
    );
  });
});
