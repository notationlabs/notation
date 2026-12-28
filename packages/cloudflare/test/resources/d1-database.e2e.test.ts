import { expect, it } from "vitest";
import {
  api,
  databasesWithPrefix,
  describeE2e,
  useProject,
  type AccountDatabase,
} from "../e2e";

describeE2e("D1Database", () => {
  const project = useProject();
  const names = {
    orders: `${project.scope}orders`,
    // The longest name that Cloudflare accepts, in mixed case.
    eu: `${project.scope}EU_`.padEnd(254, "x") + "-",
    theirs: `${project.scope}theirs`,
  };

  type Config = { DatabaseName: string } & Record<string, unknown>;

  function writeProject(databases: Record<string, Config>) {
    project.write(
      "infra/main.ts",
      `
      import { d1 } from "@notation/cloudflare/resources";

      ${Object.entries(databases)
        .map(
          ([id, config]) =>
            `new d1.D1Database("database:${id}", { config: ${JSON.stringify(config)} });`,
        )
        .join("\n")}
      `,
    );
  }

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  /** The database's details. The list leaves out the replication mode. */
  async function databaseNamed(name: string): Promise<AccountDatabase> {
    const { errors, result } = await api<AccountDatabase>(
      "GET",
      `/d1/database/${name}`,
    );
    expect(errors).toEqual([]);
    expect(result.name).toBe(name);
    return result;
  }

  const orders = { DatabaseName: names.orders };
  const eu = {
    DatabaseName: names.eu,
    Jurisdiction: "eu",
    PrimaryLocationHint: "weur",
    ReadReplicationMode: "auto",
  };
  const unchanged = {
    "cloudflare:d1-database:database:orders": "noop",
    "cloudflare:d1-database:database:eu": "noop",
  };
  let ordersId: string;
  let euId: string;

  it("creates a database with Cloudflare's defaults, and one with each setting", async () => {
    writeProject({ orders, eu });
    await project.notation("deploy");

    const created = await databaseNamed(names.orders);
    ordersId = created.uuid;
    expect(created.read_replication).toEqual({ mode: "disabled" });
    expect(created.jurisdiction ?? null).toBeNull();
    const createdEu = await databaseNamed(names.eu);
    euId = createdEu.uuid;
    expect(createdEu).toMatchObject({
      jurisdiction: "eu",
      read_replication: { mode: "auto" },
    });
  });

  it("plans no change after the deploy, also when the code sets the default mode or changes the location hint", async () => {
    expect(await decisions()).toEqual(unchanged);

    writeProject({
      orders: { ...orders, ReadReplicationMode: "disabled" },
      eu: { ...eu, PrimaryLocationHint: "eeur" },
    });
    expect(await decisions()).toEqual(unchanged);
  });

  it("changes the replication mode in place, and resets it when it is removed from the code", async () => {
    const { ReadReplicationMode: _, ...euWithoutMode } = eu;
    writeProject({
      orders: { ...orders, ReadReplicationMode: "auto" },
      eu: euWithoutMode,
    });
    await project.notation("deploy");

    expect(await databaseNamed(names.orders)).toMatchObject({
      uuid: ordersId,
      read_replication: { mode: "auto" },
    });
    expect(await databaseNamed(names.eu)).toMatchObject({
      uuid: euId,
      jurisdiction: "eu",
      read_replication: { mode: "disabled" },
    });
    expect(await decisions()).toEqual(unchanged);
  });

  it("refuses to rename a database or change its jurisdiction", async () => {
    writeProject({ orders: { DatabaseName: `${names.orders}-2` }, eu });
    await expect(project.notation("deploy")).rejects.toThrow(
      "Cloudflare can't rename a database",
    );
    writeProject({ orders: { ...orders, Jurisdiction: "eu" }, eu });
    await expect(project.notation("deploy")).rejects.toThrow(
      "The jurisdiction of this D1 database is not set",
    );

    expect((await databaseNamed(names.orders)).uuid).toBe(ordersId);
  });

  it("sets back a mode that changes outside notation, and creates a deleted database again", async () => {
    writeProject({ orders, eu });
    await project.notation("deploy");
    const changed = await api("PUT", `/d1/database/${ordersId}`, {
      read_replication: { mode: "auto" },
    });
    expect(changed.errors).toEqual([]);
    expect((await api("DELETE", `/d1/database/${euId}`)).errors).toEqual([]);
    expect(await decisions()).toEqual({
      "cloudflare:d1-database:database:orders": "drift-update",
      "cloudflare:d1-database:database:eu": "drift-recreate",
    });

    await project.notation("deploy");

    expect(await databaseNamed(names.orders)).toMatchObject({
      uuid: ordersId,
      read_replication: { mode: "disabled" },
    });
    expect((await databaseNamed(names.eu)).uuid).not.toBe(euId);
  });

  it("doesn't take over a database that has the name", async () => {
    const theirs = await api<{ uuid: string }>("POST", "/d1/database", {
      name: names.theirs,
    });
    expect(theirs.errors).toEqual([]);
    const { uuid } = theirs.result;
    let deleted = false;
    const deleteTheirs = async () => {
      if (deleted) return;
      expect((await api("DELETE", `/d1/database/${uuid}`)).errors).toEqual([]);
      deleted = true;
    };
    project.onCleanup(deleteTheirs);

    writeProject({ orders, eu, theirs: { DatabaseName: names.theirs } });
    await expect(project.notation("deploy")).rejects.toThrow(
      `already has a D1 database named ${names.theirs}`,
    );

    expect((await databaseNamed(names.theirs)).uuid).toBe(uuid);
    await deleteTheirs();
  });

  it("deletes the databases on destroy", async () => {
    await project.notation("destroy");

    expect(await databasesWithPrefix(project.scope)).toEqual([]);
  });
});
