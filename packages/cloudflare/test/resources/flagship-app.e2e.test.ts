import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type CloudflareApp = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
};

const APPS = "/flagship/apps";

/**
 * The apps whose name starts with `runPrefix`. The list shows a new, renamed
 * or deleted app correctly only after about 30 seconds.
 */
async function appsOfRun(): Promise<CloudflareApp[]> {
  const response = await api<CloudflareApp[]>("GET", APPS);
  if (!response.success) {
    throw new Error(
      `Listing the apps failed: ${JSON.stringify(response.errors)}`,
    );
  }
  return response.result.filter(({ name }) => name.startsWith(runPrefix));
}

/** Waits for an app that `known` doesn't have, and returns it. */
async function newApp(known: string[]): Promise<CloudflareApp> {
  const unknown = async () =>
    (await appsOfRun()).filter(({ id }) => !known.includes(id));
  await expect
    .poll(async () => (await unknown()).length, {
      timeout: 120_000,
      interval: 3_000,
    })
    .toBe(1);
  return (await unknown())[0]!;
}

async function getApp(id: string): Promise<CloudflareApp | undefined> {
  const response = await api<CloudflareApp>("GET", `${APPS}/${id}`);
  if (response.status === 404) return undefined;
  expect(response.errors).toEqual([]);
  return response.result;
}

async function removeApp(id: string) {
  const response = await api("DELETE", `${APPS}/${id}`);
  if (!response.success && response.status !== 404) {
    throw new Error(
      `Deleting the app ${id} failed: ${JSON.stringify(response.errors)}`,
    );
  }
}

describeE2e("FlagshipApp", () => {
  const project = useProject();
  const name = `${runPrefix}-Checkout_1`;
  const renamed = `${runPrefix}-payments`;
  const flag = `${runPrefix}-flag`;
  /** An app with the same name that notation doesn't manage. */
  let theirs: CloudflareApp;
  let appId: string;

  function writeProject(AppName: string) {
    project.write(
      "infra/main.ts",
      `
      import { flagship } from "@notation/cloudflare/resources";

      new flagship.FlagshipApp("app:checkout", { config: { AppName: ${JSON.stringify(AppName)} } });
      `,
    );
  }

  const decisions = async () =>
    (await project.plan()).nodes.map(({ decision }) => decision);

  // Runs last, after the destroy and the other cleanups. It isn't part of the
  // check for leftovers in `useProject`, because the other e2e tests would then
  // need a token with a Flagship permission. The list has every app that the
  // tests created, because each test that creates one waits for it to appear.
  beforeAll(() => {
    project.onCleanup(async () => {
      const deadline = Date.now() + 120_000;
      let left = await appsOfRun();
      while (left.length > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        left = await appsOfRun();
      }
      if (left.length > 0) {
        throw new Error(
          `The run left these Flagship apps: ${left.map(({ name, id }) => `${name} (${id})`).join(", ")}`,
        );
      }
    });
  });

  it("creates an app, also when another one has the name", async () => {
    const existing = await api<CloudflareApp>("POST", APPS, { name });
    expect(existing.errors).toEqual([]);
    theirs = existing.result;
    project.onCleanup(() => removeApp(theirs.id));
    writeProject(name);

    await project.notation("deploy");

    const created = await newApp([theirs.id]);
    expect(created.name).toBe(name);
    appId = created.id;
  });

  it("plans and changes nothing on the next deploy", async () => {
    const before = await getApp(appId);

    expect(await decisions()).toEqual(["noop"]);
    await project.notation("deploy");

    expect(await getApp(appId)).toEqual(before);
  });

  it("renames the app in place, and keeps its flags", async () => {
    const created = await api("POST", `${APPS}/${appId}/flags`, {
      key: flag,
      enabled: true,
      default_variation: "on",
      variations: { on: true, off: false },
      rules: [],
    });
    expect(created.errors).toEqual([]);
    const getFlag = () => api("GET", `${APPS}/${appId}/flags/${flag}`);
    const before = await getFlag();
    expect(before.result).toMatchObject({ key: flag });
    // A write to a flag changes the app's `updated_at`, which isn't drift.
    expect(await decisions()).toEqual(["noop"]);
    writeProject(renamed);

    await project.notation("deploy");

    expect((await getApp(appId))!.name).toBe(renamed);
    expect((await getFlag()).result).toEqual(before.result);
  });

  it("sets the name back after a rename outside notation", async () => {
    const response = await api("PUT", `${APPS}/${appId}`, { name });
    expect(response.errors).toEqual([]);

    expect(await decisions()).toEqual(["drift-update"]);
    await project.notation("deploy");

    expect((await getApp(appId))!.name).toBe(renamed);
  });

  it("creates an app again that was deleted outside notation", async () => {
    await removeApp(appId);
    expect(await getApp(appId)).toBeUndefined();

    await project.notation("deploy");

    const created = await newApp([theirs.id, appId]);
    expect(created.name).toBe(renamed);
    appId = created.id;
  });

  it("deletes its own app on destroy, and no other app", async () => {
    await project.notation("destroy");

    expect(await getApp(appId)).toBeUndefined();
    expect(await getApp(theirs.id)).toEqual(theirs);
  });
});
