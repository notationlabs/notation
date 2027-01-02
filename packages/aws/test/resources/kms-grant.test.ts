import { afterEach, beforeEach, expect, it } from "vitest";
import { KMSGrant } from "src/resources/kms";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const KeyId = "arn:aws:kms:us-west-2:123456789012:key/1234-abcd";
const role = "arn:aws:iam::123456789012:role/orders";

let grants: Record<string, any>[];
let failures: Error[];
let keyExists: boolean;
let made: number;
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  grants = [];
  failures = [];
  keyExists = true;
  made = 0;
  fake = fakeDeploys(sdkClient("kms", "KMSClient"), [KMSGrant], {
    // One grant on each page.
    ListGrants({ GrantId, Marker = "0" }) {
      // AWS can answer with 400, where the blueprint records 404.
      if (!keyExists) throw awsError("NotFoundException");
      const found = grants.filter(
        (grant) => !GrantId || grant.GrantId === GrantId,
      );
      const at = Number(Marker);
      const Truncated = at + 1 < found.length;
      return {
        Grants: found.slice(at, at + 1),
        Truncated,
        ...(Truncated && { NextMarker: String(at + 1) }),
      };
    },
    CreateGrant(input) {
      const grant = { ...input, GrantId: `grant-${++made}` };
      grants.push(grant);
      const error = failures.shift();
      if (error) throw error;
      return { GrantId: grant.GrantId, GrantToken: "secret-token" };
    },
    RevokeGrant({ GrantId }) {
      if (!grants.some((grant) => grant.GrantId === GrantId)) {
        throw awsError("NotFoundException");
      }
      grants = grants.filter((grant) => grant.GrantId !== GrantId);
    },
  });
});

afterEach(() => fake.restore());

type Config = NonNullable<ConstructorParameters<typeof KMSGrant>[1]>["config"];
const base: Config = {
  KeyId,
  Name: "orders",
  GranteePrincipal: role,
  Operations: ["Decrypt"],
};
const deploy = (config: Partial<Config> = {}) =>
  fake.deploy(() => new KMSGrant("orders", { config: { ...base, ...config } }));
const theirs = (Name: string) => ({ ...base, Name, GrantId: `their-${Name}` });

it("creates a grant without saving its token, and revokes only that", async () => {
  grants = [theirs("a"), theirs("b")];
  await deploy();
  await deploy();
  expect(fake.takeWrites().map(([call]) => call)).toEqual(["CreateGrant"]);
  const saved = JSON.stringify(await fake.runtime.state.values());
  expect(saved).toContain("grant-1");
  expect(saved + JSON.stringify(fake.events)).not.toContain("secret-token");

  await fake.destroy();
  expect(fake.takeWrites()).toEqual([
    ["RevokeGrant", { KeyId, GrantId: "grant-1" }],
  ]);
  expect(grants).toHaveLength(2);
});

it("refuses a name on any page of the grants", async () => {
  grants = [theirs("a"), theirs("orders")];
  await expect(deploy()).rejects.toThrow("the grant their-orders");
  await fake.destroy().catch(() => {});
  expect(fake.takeWrites()).toEqual([]);
});

it("doesn't make a second grant after a lost answer", async () => {
  failures = [
    Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  ];
  await expect(deploy()).rejects.toThrow();
  await expect(deploy()).rejects.toThrow("already has a grant named orders");
  expect(grants).toHaveLength(1);
});

it("refuses to change a grant", async () => {
  await deploy();
  fake.takeWrites();
  await expect(
    deploy({ Operations: ["Decrypt", "Encrypt"] }),
  ).rejects.toThrow();
  expect(fake.takeWrites()).toEqual([]);
});

it("creates a grant again that someone revoked", async () => {
  await deploy();
  grants = [];
  await deploy();
  expect(grants).toMatchObject([{ GrantId: "grant-2" }]);
});

it("accepts that the grant or the key is already gone", async () => {
  await deploy();
  grants = [];
  keyExists = false;
  await fake.destroy();
  expect(await fake.runtime.state.values()).toEqual([]);
});

it("needs exactly one grantee", async () => {
  await expect(
    deploy({ GranteeServicePrincipal: "dynamodb.amazonaws.com" }),
  ).rejects.toThrow("either GranteePrincipal or GranteeServicePrincipal");
  await expect(deploy({ GranteePrincipal: undefined })).rejects.toThrow(
    "either GranteePrincipal or GranteeServicePrincipal",
  );
  await expect(deploy({ KeyId: "alias/orders" })).rejects.toThrow("alias");
});
