import { expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type CloudflareApp = { id: string; name: string };
type CloudflareFlag = {
  key: string;
  enabled: boolean;
  variations: Record<string, unknown>;
  rules: { conditions: unknown[] }[];
  updated_at: string;
};

const APPS = "/flagship/apps";

describeE2e("FlagshipFlag", () => {
  const project = useProject();
  const appName = `${runPrefix}-shop`;
  const checkout = `${runPrefix}-New_Checkout`;
  const renamed = `${runPrefix}-checkout-v2`;
  const theme = `${runPrefix}-theme`;
  /** A flag that notation doesn't manage. */
  const theirs = `${runPrefix}-theirs`;
  let appId: string;

  const flagPath = (key: string) => `${APPS}/${appId}/flags/${key}`;

  async function getFlag(key: string): Promise<CloudflareFlag | undefined> {
    const response = await api<CloudflareFlag>("GET", flagPath(key));
    if (response.status === 404) return undefined;
    expect(response.errors).toEqual([]);
    return response.result;
  }

  // The values are ones that Cloudflare could store in another form.
  const rules = [
    {
      priority: 20,
      conditions: [],
      serve_variation: "on",
      rollout: { percentage: 33.33, attribute: "user.id" },
    },
    {
      priority: 3,
      conditions: [
        { attribute: "plan", operator: "in", value: ["Pro", " ", 1, true] },
        {
          logical_operator: "OR",
          clauses: [
            { attribute: "email", operator: "ends_with", value: "@é.com " },
            {
              logical_operator: "AND",
              clauses: [
                {
                  attribute: "country",
                  operator: "equals",
                  value: "nz",
                  case_sensitive: false,
                },
                {
                  attribute: "created",
                  operator: "greater_than_or_equals",
                  value: "2026-01-31T09:00:00Z",
                },
                { attribute: "orders", operator: "less_than", value: 0.1 },
              ],
            },
          ],
        },
      ],
      serve_variation: "on",
    },
  ];

  function writeProject({
    key = checkout,
    changes = {},
  }: { key?: string; changes?: object } = {}) {
    const checkoutConfig = {
      Key: key,
      Enabled: true,
      Variations: { on: true, off: false },
      DefaultVariation: "off",
      Rules: rules,
      Description: "  The new checkout\n",
      Metadata: { owner: " payments ", ticket: 1.5, beta: true, note: "" },
      ...changes,
    };
    const themeConfig = {
      Key: theme,
      Enabled: false,
      Variations: {
        light: { z: 1.5, a: [null, { b: "é " }], "": "" },
        none: [],
      },
      DefaultVariation: "none",
    };
    project.write(
      "infra/main.ts",
      `
      import { flagship } from "@notation/cloudflare/resources";

      const app = new flagship.FlagshipApp("app:shop", { config: { AppName: ${JSON.stringify(appName)} } });
      new flagship.FlagshipFlag("flag:checkout", { config: ${JSON.stringify(checkoutConfig)}, dependencies: { app } });
      new flagship.FlagshipFlag("flag:theme", { config: ${JSON.stringify(themeConfig)}, dependencies: { app } });
      `,
    );
  }

  const decisions = async () =>
    Object.fromEntries(
      (await project.plan()).nodes.map(({ id, decision }) => [
        id.replace(/^.*:/, ""),
        decision,
      ]),
    );
  const unchanged = { shop: "noop", checkout: "noop", theme: "noop" };

  it("creates an app with two flags", async () => {
    writeProject();
    await project.notation("deploy");

    // The list shows a new app only after about 30 seconds.
    await expect
      .poll(
        async () => {
          const { result } = await api<CloudflareApp[]>("GET", APPS);
          appId = result.find(({ name }) => name === appName)?.id ?? "";
          return appId;
        },
        { timeout: 120_000, interval: 3_000 },
      )
      .not.toBe("");

    expect(await getFlag(checkout)).toMatchObject({
      enabled: true,
      variations: { on: true, off: false },
      default_variation: "off",
      rules,
      description: "  The new checkout\n",
      metadata: { owner: " payments ", ticket: 1.5, beta: true, note: "" },
      public: false,
    });
    expect(await getFlag(theme)).toMatchObject({
      enabled: false,
      type: "json",
      rules: [],
      description: null,
      public: false,
    });
  });

  it("plans and changes nothing on the next deploy", async () => {
    const before = [await getFlag(checkout), await getFlag(theme)];

    expect(await decisions()).toEqual(unchanged);
    await project.notation("deploy");

    expect([await getFlag(checkout), await getFlag(theme)]).toEqual(before);
  });

  it("changes a flag in place, and clears what the config leaves out", async () => {
    writeProject({
      changes: {
        Variations: { on: "blue", off: "", beta: "green" },
        DefaultVariation: "beta",
        Rules: undefined,
        Description: undefined,
        Metadata: undefined,
        Public: true,
      },
    });

    await project.notation("deploy");

    const flag = await getFlag(checkout);
    expect(flag).toMatchObject({
      type: "string",
      variations: { on: "blue", off: "", beta: "green" },
      default_variation: "beta",
      rules: [],
      description: null,
      public: true,
    });
    expect(flag).not.toHaveProperty("metadata");
    expect(await decisions()).toEqual(unchanged);
  });

  it("sets back a flag that was switched off outside notation", async () => {
    const response = await api("PATCH", flagPath(checkout), {
      enabled: false,
      description: "Off",
      metadata: { by: "hand" },
    });
    expect(response.errors).toEqual([]);

    expect(await decisions()).toEqual({
      ...unchanged,
      checkout: "drift-update",
    });
    await project.notation("deploy");

    const flag = await getFlag(checkout);
    expect(flag).toMatchObject({ enabled: true, description: null });
    expect(flag).not.toHaveProperty("metadata");
  });

  it("creates a flag again that was deleted outside notation", async () => {
    const response = await api("DELETE", flagPath(theme));
    expect(response.errors).toEqual([]);

    await project.notation("deploy");

    expect(await getFlag(theme)).toMatchObject({ enabled: false });
  });

  it("doesn't take over an existing flag, and keeps the old one", async () => {
    const created = await api("POST", `${APPS}/${appId}/flags`, {
      key: theirs,
      enabled: false,
      default_variation: "a",
      variations: { a: 1 },
      rules: [],
    });
    expect(created.errors).toEqual([]);
    const before = await getFlag(theirs);
    writeProject({ key: theirs });

    await expect(project.notation("deploy")).rejects.toThrow(
      `already has a flag with the key ${theirs}`,
    );

    expect(await getFlag(theirs)).toEqual(before);
    expect(await getFlag(checkout)).toBeDefined();
  });

  it("replaces a flag whose key changes", async () => {
    writeProject({ key: renamed });

    await project.notation("deploy");

    expect(await getFlag(renamed)).toMatchObject({ enabled: true });
    expect(await getFlag(checkout)).toBeUndefined();
    expect(await decisions()).toEqual(unchanged);
  });

  it("deletes a flag that leaves the code, and no other flag", async () => {
    project.write(
      "infra/main.ts",
      `
      import { flagship } from "@notation/cloudflare/resources";

      new flagship.FlagshipApp("app:shop", { config: { AppName: ${JSON.stringify(appName)} } });
      `,
    );

    await project.notation("deploy");

    expect(await getFlag(renamed)).toBeUndefined();
    expect(await getFlag(theme)).toBeUndefined();
    expect(await getFlag(theirs)).toBeDefined();
  });

  it("deletes the flags and the app on destroy", async () => {
    writeProject();
    await project.notation("deploy");
    expect(await getFlag(checkout)).toBeDefined();

    await project.notation("destroy");

    expect((await api("GET", `${APPS}/${appId}`)).status).toBe(404);
  });
});
