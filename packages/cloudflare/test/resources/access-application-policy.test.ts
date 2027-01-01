import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { AccessApplicationPolicy } from "src/resources/access";
import { calls, fail, mockFetch, ok } from "../mock-api";

// The tests of `AccessPolicy` cover the rules and the other shared params.

const key = { AccountId: "acc", AppId: "a1", PolicyId: "p1" };
const include = [{ email: { email: "a@example.com" } }];
const policy = new AccessApplicationPolicy("policy:ops", {
  config: {
    AppId: "a1",
    PolicyName: "Ops",
    Precedence: 3,
    Decision: "allow",
    Include: include,
  },
});
const stored = {
  id: "p1",
  name: "Ops",
  precedence: 3,
  decision: "allow",
  include,
  exclude: [],
  require: [],
  reusable: false,
};
const invalid = (reason: string) => () =>
  fail(400, 12130, `access.api.error.invalid_request: ${reason}`);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("says what to do when another policy has the precedence", async () => {
  mockFetch(invalid("policy precedences must be unique"));

  await expect(policy.create(await policy.getParams())).rejects.toThrow(
    "already has a policy with the Precedence 3",
  );
});

// A PUT without a precedence would move the policy to the last place.
it("sends the precedence and the fields that it doesn't manage in an update", async () => {
  mockFetch(() => ok({ ...stored, isolation_required: true }));

  const params = await policy.getParams();
  await policy.update!(key, params, params, {} as never);

  expect(calls.map(({ method }) => method)).toEqual(["GET", "PUT"]);
  expect(JSON.parse(calls[1]!.body as string)).toEqual({
    precedence: 3,
    name: "Ops",
    decision: "allow",
    include,
    isolation_required: true,
  });
});

it.each([
  ["policy", 12083, 12135],
  ["application", 11021, 11021],
])("is gone with a missing %s", async (_name, readCode, deleteCode) => {
  mockFetch(({ method }) =>
    method === "GET"
      ? fail(
          404,
          readCode,
          readCode === 11021
            ? "access.api.error.unknown_application"
            : "access.api.error.policy_not_found",
        )
      : fail(
          404,
          deleteCode,
          deleteCode === 11021
            ? "access.api.error.unknown_application"
            : "access.api.error.not_found",
        ),
  );

  await expect(policy.read!(key)).rejects.toThrow(ResourceNotFoundError);
  await expect(policy.delete(key, {} as never)).resolves.toBeUndefined();
});

it("doesn't delete a policy that became reusable", async () => {
  mockFetch(invalid("policy is reusable"));

  await expect(policy.delete(key, {} as never)).rejects.toThrow(
    ResourceDeletionRefusedError,
  );
});
