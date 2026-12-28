import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { D1DatabaseTags } from "src/resources/d1/d1-database-tags";
import { calls, fail, mockFetch, ok } from "../mock-api";

const TAGS_URL = "https://api.cloudflare.com/client/v4/accounts/acc/tags";
const DatabaseId = "01234567-89ab-cdef-0123-456789abcdef";
const DATABASE_QUERY = `resource_id=${DatabaseId}&resource_type=d1_database`;

const UNTAGGED = "v1:RBNvo1WzZ4oRRq0W9-hkng";

const key = { AccountId: "acc", DatabaseId };
const Tags = { team: "platform", "équipe.x-1_": "Å ü!", blank: "" };
const params = { ...key, Tags };

const databaseTags = new D1DatabaseTags("database:orders:tags", {
  config: { DatabaseId, Tags },
});

const stored = (tags: Record<string, string>, etag = "v1:tagged") =>
  ok({ type: "d1_database", id: DatabaseId, name: "", tags, etag });
const untagged = () => stored({}, UNTAGGED);
const changed = () =>
  fail(412, 1019, "ETag mismatch: resource has been modified");
const serverError = () => fail(500, 777, "internal service error");

let ifMatch: (string | null)[];

function mockResponses(responses: Response[]) {
  mockFetch((_call, headers) => {
    ifMatch.push(new Headers(headers).get("If-Match"));
    return responses.shift()!;
  });
}

const requests = () =>
  calls.map(({ method, url, body }) => ({
    method,
    url,
    body: body === undefined ? undefined : JSON.parse(body as string),
  }));

const methods = () => calls.map((call) => call.method);

const put = (tags: Record<string, string>) => ({
  method: "PUT",
  url: TAGS_URL,
  body: { resource_type: "d1_database", resource_id: DatabaseId, tags },
});

beforeEach(() => {
  calls.length = 0;
  ifMatch = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("D1DatabaseTags", () => {
  it("tags a database that has no tags, on the condition that it still has none", async () => {
    mockResponses([untagged(), stored(Tags)]);

    await databaseTags.create(params);

    expect(requests()).toEqual([
      { method: "GET", url: `${TAGS_URL}?${DATABASE_QUERY}`, body: undefined },
      put(Tags),
    ]);
    expect(ifMatch).toEqual([null, UNTAGGED]);
  });

  it("doesn't replace tags that exist", async () => {
    mockResponses([stored({ theirs: "1" })]);

    await expect(databaseTags.create(params)).rejects.toThrow(
      `The D1 database ${DatabaseId} in the Cloudflare account acc already has tags.`,
    );
    expect(methods()).toEqual(["GET"]);
  });

  it("fails when the database gets tags between the check and the PUT", async () => {
    mockResponses([untagged(), changed()]);

    await expect(databaseTags.create(params)).rejects.toThrow(
      "already has tags",
    );
  });

  it("fails the second of two D1DatabaseTags created for a database at once", async () => {
    let tagged = false;
    // Accepts every PUT, so that only the change queue can keep the two apart.
    mockFetch(async ({ method }) => {
      const found = tagged;
      if (method === "PUT") tagged = true;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return method === "PUT" || found ? stored(Tags) : untagged();
    });

    const results = await Promise.allSettled([
      databaseTags.create(params),
      databaseTags.create(params),
    ]);

    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
  });

  it("reports a create whose PUT got a server error as unknown", async () => {
    mockResponses([untagged(), serverError()]);

    await expect(databaseTags.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report a create whose check got a server error as unknown", async () => {
    mockFetch(() => serverError());

    const error = await databaseTags.create(params).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(methods()).not.toContain("PUT");
  });

  it("reads the tags", async () => {
    mockResponses([stored(Tags)]);

    await expect(databaseTags.read!(key)).resolves.toStrictEqual(params);
  });

  it("reads as not found when the database has no tags", async () => {
    mockResponses([untagged()]);

    await expect(databaseTags.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("replaces every tag on update", async () => {
    mockResponses([stored({ env: "prod" })]);
    const next = { ...key, Tags: { env: "prod" } };

    await databaseTags.update!(key, next, next, {} as any);

    expect(requests()).toEqual([put({ env: "prod" })]);
  });

  it("deletes the tags", async () => {
    mockResponses([new Response(null, { status: 204 })]);

    await databaseTags.delete(key, {} as any);

    expect(requests()).toEqual([
      {
        method: "DELETE",
        url: `${TAGS_URL}?${DATABASE_QUERY}`,
        body: undefined,
      },
    ]);
  });

  // Cloudflare accepts each of these, but keeps its tags apart from the tags
  // of the ID.
  it.each([
    ["the ID in upper case", DatabaseId.toUpperCase()],
    ["the database's name", "shop--dev--orders"],
  ])("refuses %s as the DatabaseId", (_, value) => {
    const { validate } = databaseTags.schema.DatabaseId.value["~standard"];
    const isValid = (id: string) => !("issues" in validate(id));

    expect(isValid(DatabaseId)).toBe(true);
    expect(isValid(value)).toBe(false);
  });
});
