import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayList, type GatewayListItem } from "src/resources/gateway";
import { calls, fail, mockFetch, ok } from "../mock-api";

const key = { AccountId: "acc", ListId: "list" };
const live = { id: "list", name: "blocked", type: "DOMAIN", description: "" };

const list = (
  Items: GatewayListItem[],
  Type: "DOMAIN" | "URL" | "EMAIL" | "SERIAL" = "DOMAIN",
) => new GatewayList("list", { config: { ListName: "blocked", Type, Items } });

/** Serves `pages` as the pages of the list's items. */
const mockPages = (pages: object[][], total_count?: number) =>
  mockFetch(({ url }) => {
    const { pathname, searchParams } = new URL(url);
    if (!pathname.endsWith("/items")) return ok(live);
    return Response.json({
      success: true,
      errors: [],
      result: pages[Number(searchParams.get("page")) - 1] ?? [],
      result_info: { total_count },
    });
  });

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("GatewayList", () => {
  it.each([
    ["with a total", 3, 3],
    // It reads on until a page adds no item.
    ["without a total", undefined, 4],
  ])("reads every page of items, %s", async (_name, total, requests) => {
    mockPages(
      [
        [{ value: "c.example", description: "" }, { value: "a.example" }],
        [{ value: "b.example", description: "B", created_at: "2027-01-01" }],
      ],
      total,
    );

    expect(await list([{ value: "a.example" }]).read!(key)).toEqual({
      ...key,
      ListName: "blocked",
      Description: undefined,
      Items: [
        { value: "a.example" },
        { value: "b.example", description: "B" },
        { value: "c.example" },
      ],
    });
    expect(calls).toHaveLength(requests);
  });

  it("stops when Cloudflare returns fewer items than the total", async () => {
    mockPages([[{ value: "a.example" }]], 2);

    await list([{ value: "a.example" }]).read!(key);

    expect(calls).toHaveLength(3);
  });

  it("reports a missing list, and deletes it without an error", async () => {
    mockFetch(() => fail(404, 1000, "not found"));
    const missing = list([{ value: "a.example" }]);

    await expect(missing.read!(key)).rejects.toThrow("was not found");
    await expect(missing.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("puts the items in the order of a read", async () => {
    const params = await list([
      { value: "b.example" },
      { value: "a.example", description: "A" },
    ]).getParams();

    expect(params.Items).toEqual([
      { value: "a.example", description: "A" },
      { value: "b.example" },
    ]);
  });

  it.each([
    ["DOMAIN", "Shop.example"],
    ["DOMAIN", "*.shop.example"],
    ["DOMAIN", "bücher.example"],
    ["URL", "https://bücher.example/"],
    ["EMAIL", "Ada@shop.example"],
  ] as const)("refuses the %s item %s", async (type, value) => {
    await expect(list([{ value }], type).getParams()).rejects.toThrow(
      `The Gateway list item "${value}" must be`,
    );
  });

  it("keeps the capitals of a serial number", async () => {
    const params = await list([{ value: "C02XL0" }], "SERIAL").getParams();
    expect(params.Items).toEqual([{ value: "C02XL0" }]);
  });
});
