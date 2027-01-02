import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  createResourceRegistry,
  instanceHash,
  type ReconcilerEvent,
} from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import {
  AppSyncAccessKey,
  AppSyncApi,
  AppSyncChannelNamespace,
  AppSyncDataSource,
  AppSyncFunction,
  AppSyncGraphqlApi,
  AppSyncGraphqlSchema,
  AppSyncResolver,
} from "src/resources/appsync";
import { appSyncClient } from "src/resources/appsync/client";
import { describeE2e, runPrefix } from "../e2e";
import { code, runtime as js } from "./app-sync-function.example";
import { example as namespaceExample } from "./app-sync-channel-namespace.example";
import { example as sourceExample } from "./app-sync-data-source.example";
import { example as resolverExample } from "./app-sync-resolver.example";
import { expectConflict } from "./conflict";

const HOUR = 3600;
const Expires = (Math.floor(Date.now() / 1000 / HOUR) + 48) * HOUR;
const SCHEMA = "type Query { order: String orders: String }";
const PIPELINE = `
export const request = () => ({});
export const response = (ctx) => ctx.prev.result;
`;

/** What a test changes in the app. */
type Changes = {
  definition?: string;
  sourceName?: string;
  fieldName?: string;
  namespaceName?: string;
  visibility?: "PRIVATE";
  keyOfEvents?: boolean;
  functionOfOther?: boolean;
};

const declareApp = (name: string, changes: Changes) => {
  const api = new AppSyncGraphqlApi("api", {
    config: {
      GraphqlApiName: name,
      AuthenticationType: "API_KEY",
      Visibility: changes.visibility ?? "GLOBAL",
    },
  });
  const other = new AppSyncGraphqlApi("other", {
    config: { GraphqlApiName: `${name}-other`, AuthenticationType: "AWS_IAM" },
  });
  const ApiId = api.outputRef("ApiId");
  const schema = new AppSyncGraphqlSchema("schema", {
    config: { ApiId, Definition: changes.definition ?? SCHEMA },
  });
  const source = new AppSyncDataSource("source", {
    config: {
      ApiId,
      DataSourceName: changes.sourceName ?? "nothing",
      Type: "NONE",
    },
  });
  const load = new AppSyncFunction("load", {
    config: {
      ApiId: changes.functionOfOther ? other.outputRef("ApiId") : ApiId,
      FunctionName: "load",
      DataSourceName: source.outputRef("DataSourceName"),
      Runtime: js,
      Code: code("order"),
    },
  });
  const resolved = { ApiId: schema.outputRef("ApiId"), TypeName: "Query" };
  new AppSyncResolver("order", {
    config: {
      ...resolved,
      FieldName: changes.fieldName ?? "order",
      DataSourceName: source.outputRef("DataSourceName"),
      Runtime: js,
      Code: code("order"),
    },
  });
  new AppSyncResolver("orders", {
    config: {
      ...resolved,
      FieldName: "orders",
      Kind: "PIPELINE",
      PipelineConfig: { functions: [load.outputRef("FunctionId")] },
      Runtime: js,
      Code: PIPELINE,
    },
  });
  const modes = [{ authType: "API_KEY" as const }];
  const events = new AppSyncApi("events", {
    config: {
      ApiName: name,
      EventConfig: {
        authProviders: modes,
        connectionAuthModes: modes,
        defaultPublishAuthModes: modes,
        defaultSubscribeAuthModes: modes,
      },
    },
  });
  new AppSyncChannelNamespace("namespace", {
    config: {
      ApiId: events.outputRef("ApiId"),
      ChannelNamespaceName: changes.namespaceName ?? "orders",
    },
  });
  new AppSyncAccessKey("key", {
    config: {
      ApiId: changes.keyOfEvents ? events.outputRef("ApiId") : ApiId,
      Expires,
    },
  });
  new AppSyncAccessKey("event-key", {
    config: { ApiId: events.outputRef("ApiId"), Expires },
  });
};

/** The names of the APIs of both kinds that start with the prefix. */
async function apisWith(prefix: string): Promise<string[]> {
  const names: string[] = [];
  let nextToken: string | undefined;
  do {
    const page = await appSyncClient().listGraphqlApis({ nextToken });
    names.push(...(page.graphqlApis ?? []).map(({ name }) => name!));
    nextToken = page.nextToken || undefined;
  } while (nextToken);
  do {
    const page = await appSyncClient().listApis({ nextToken });
    names.push(...(page.apis ?? []).map(({ name }) => name!));
    nextToken = page.nextToken || undefined;
  } while (nextToken);
  return names.filter((name) => name.startsWith(prefix));
}

const schemaOf = async (apiId: string) => {
  const { schema } = await appSyncClient().getIntrospectionSchema({
    apiId,
    format: "SDL",
  });
  return new TextDecoder().decode(schema);
};

const API = "aws:app-sync-graphql-api:api";
const SCHEMA_RECORD = "aws:app-sync-graphql-schema:schema";

type Deployment = {
  /**
   * Deploys what `declare` declares, and returns what deploy decided to do.
   * Replaces the resources with the IDs in `replace`, as the flags
   * `--replace` and `--override-loss-protection` do.
   */
  deploy: (declare: () => void, replace?: string[]) => Promise<Set<string>>;
  records: () => Promise<Record<string, object>>;
  /** The ID of the API in the state record. */
  apiIdOf: (id: string) => Promise<string>;
};

/** Runs a test in a deployment, then destroys it and checks that nothing is left. */
async function inDeployment(
  name: string,
  test: (deployment: Deployment) => Promise<void>,
) {
  const scope = { app: name, stage: "e2e" };
  const dir = mkdtempSync(join(tmpdir(), `${name}-`));
  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(dir, "state.db"),
  });
  let executions = 0;
  // Destroy also deletes what only the state has, so it needs the classes.
  const registry = createResourceRegistry(classes);
  const deploy = async (declare: () => void, replace: string[] = []) => {
    const { resources } = await collectResourceGraph(declare, { scope });
    const decisions = new Set<string>();
    const targets = await Promise.all(
      replace.map(async (id) => ({
        id,
        instanceHash: instanceHash(
          `${scope.app}:${scope.stage}`,
          resources.find((resource) => resource.id === id)!,
          (await runtime.state.get(id))!,
        ),
      })),
    );
    await runHoldingDeployment({
      workflowId: "deploy",
      executionId: `deploy-${++executions}`,
      resources,
      registry,
      runtime,
      emit: (event: ReconcilerEvent) => {
        if (event.event === "reconciler.deploy.decision") {
          decisions.add(event.decision);
        }
      },
      ...(replace.length && {
        params: {
          approval: "all" as const,
          overrides: { replace: targets, overrideLossProtection: replace },
        },
      }),
    });
    return decisions;
  };
  const records = async () =>
    Object.fromEntries(
      (await runtime.state.values()).map(({ id, output }) => [id, output]),
    );

  let failure: unknown;
  try {
    await test({
      deploy,
      records,
      apiIdOf: async (id) =>
        (await runtime.state.get(id))!.output.ApiId as string,
    });
  } catch (error) {
    failure = error;
  }
  try {
    await runHoldingDeployment({
      workflowId: "destroy",
      executionId: "destroy",
      resources: [],
      registry,
      runtime,
      params: { approval: "all" },
    });
    expect(await runtime.state.values()).toHaveLength(0);
    expect(await apisWith(name)).toEqual([]);
  } catch (error) {
    throw new AggregateError(
      [error, ...(failure ? [failure] : [])],
      `Cleanup failed for ${name}. Check ${dir}.`,
    );
  } finally {
    runtime.close();
  }
  rmSync(dir, { recursive: true });
  if (failure) throw failure;
}

const classes = [
  AppSyncAccessKey,
  AppSyncApi,
  AppSyncChannelNamespace,
  AppSyncDataSource,
  AppSyncFunction,
  AppSyncGraphqlApi,
  AppSyncGraphqlSchema,
  AppSyncResolver,
];
const unchanged = new Set(["noop"]);

describeE2e("AppSync APIs with everything in them", () => {
  it("deploys, refuses replacements, recovers and destroys", async () => {
    const name = `${runPrefix}-app`;
    await inDeployment(name, async ({ deploy, records, apiIdOf }) => {
      const app = (changes: Changes = {}, replace?: string[]) =>
        deploy(() => declareApp(name, changes), replace);
      await app();
      expect(await app()).toEqual(unchanged);
      const before = await records();
      const apiId = await apiIdOf(API);

      const refused: [Changes, RegExp][] = [
        [{ visibility: "PRIVATE" }, /Replacing this AppSyncGraphqlApi would/],
        [{ sourceName: "renamed" }, /Replacing this AppSyncDataSource would/],
        [{ functionOfOther: true }, /Replacing this AppSyncFunction would/],
        [{ fieldName: "another" }, /Replacing this AppSyncResolver would/],
        [
          { namespaceName: "renamed" },
          /Replacing this AppSyncChannelNamespace would/,
        ],
        [{ keyOfEvents: true }, /Replacing this AppSyncAccessKey would/],
      ];
      for (const [changes, message] of refused) {
        await expect(app(changes)).rejects.toThrow(message);
        expect(await records()).toEqual(before);
      }
      expect(await app()).toEqual(unchanged);

      // AppSync keeps the last schema that it accepted.
      await expect(
        app({ definition: "type Query { order: Missing }" }),
      ).rejects.toThrow(/AppSync refused the schema[^]*Missing/);
      expect(await schemaOf(apiId)).toContain("orders: String");
      await app();
      expect(await app()).toEqual(unchanged);

      // Someone deletes an API with everything in it. Deploy makes a new one.
      // It can't tell that what was in the old one is gone, so it refuses to
      // replace that until the user asks for it.
      await appSyncClient().deleteGraphqlApi({ apiId });
      await expect(app()).rejects.toThrow(/Replacing this AppSync.* would/);
      await app({}, [
        "aws:app-sync-access-key:key",
        "aws:app-sync-data-source:source",
        "aws:app-sync-function:load",
        "aws:app-sync-resolver:order",
        "aws:app-sync-resolver:orders",
      ]);
      const next = await apiIdOf(API);
      expect(next).not.toBe(apiId);
      for (const fieldName of ["order", "orders"]) {
        const { resolver } = await appSyncClient().getResolver({
          apiId: next,
          typeName: "Query",
          fieldName,
        });
        expect(resolver?.fieldName).toBe(fieldName);
      }
      expect(await app()).toEqual(unchanged);
    });
  });

  it("removes the settings that the config no longer has", async () => {
    const name = `${runPrefix}-clear`;
    await inDeployment(name, async ({ deploy, apiIdOf }) => {
      const iam = [{ authType: "AWS_IAM" as const }];
      const settings = (set: boolean) =>
        deploy(() => {
          const api = new AppSyncGraphqlApi("api", {
            config: {
              GraphqlApiName: name,
              AuthenticationType: "API_KEY",
              ...(set && {
                OwnerContact: "The shop",
                XrayEnabled: true,
                AdditionalAuthenticationProviders: [
                  { authenticationType: "AWS_IAM" },
                ],
              }),
            },
          });
          const ApiId = api.outputRef("ApiId");
          new AppSyncDataSource("source", {
            config: {
              ApiId,
              DataSourceName: "nothing",
              Type: "NONE",
              ...(set && {
                Description: "Nothing",
                MetricsConfig: "ENABLED",
              }),
            },
          });
          new AppSyncAccessKey("key", {
            config: {
              ApiId,
              Expires,
              ...(set && { Description: "The app" }),
            },
          });
          const events = new AppSyncApi("events", {
            config: {
              ApiName: name,
              EventConfig: {
                authProviders: iam,
                connectionAuthModes: iam,
                defaultPublishAuthModes: iam,
                defaultSubscribeAuthModes: iam,
              },
              ...(set && { OwnerContact: "The shop" }),
            },
          });
          new AppSyncChannelNamespace("namespace", {
            config: {
              ApiId: events.outputRef("ApiId"),
              ChannelNamespaceName: "orders",
              ...(set && { PublishAuthModes: iam }),
            },
          });
        });
      await settings(true);
      await settings(false);
      expect(await settings(false)).toEqual(unchanged);

      const client = appSyncClient();
      const apiId = await apiIdOf(API);
      const { graphqlApi } = await client.getGraphqlApi({ apiId });
      expect(graphqlApi?.xrayEnabled).toBe(false);
      expect(graphqlApi?.ownerContact).toBeUndefined();
      expect(graphqlApi?.additionalAuthenticationProviders).toBeUndefined();
      const { dataSource } = await client.getDataSource({
        apiId,
        name: "nothing",
      });
      expect(dataSource?.description).toBeUndefined();
      expect(dataSource?.metricsConfig).toBeUndefined();
      const { apiKeys } = await client.listApiKeys({ apiId });
      expect(apiKeys).toHaveLength(1);
      expect(apiKeys![0]!.description).toBeUndefined();

      const eventId = await apiIdOf("aws:app-sync-api:events");
      const { api } = await client.getApi({ apiId: eventId });
      expect(api?.ownerContact).toBeUndefined();
      const { channelNamespace } = await client.getChannelNamespace({
        apiId: eventId,
        name: "orders",
      });
      expect(channelNamespace?.publishAuthModes).toEqual([]);
    });
  });

  it("refuses a data source that the API has", async () => {
    const prefix = `${runPrefix}-source`;
    await expectConflict({
      prefix,
      first: () => new AppSyncDataSource("first", sourceExample(prefix)),
      second: (params) =>
        new AppSyncDataSource("second", {
          config: {
            ApiId: params.ApiId,
            DataSourceName: params.DataSourceName,
            Type: "NONE",
          },
        }),
    });
  });

  it("refuses a resolver of a field that has one", async () => {
    const prefix = `${runPrefix}-resolver`;
    await expectConflict({
      prefix,
      first: () => new AppSyncResolver("first", resolverExample(prefix)),
      second: ({ ApiId, TypeName, FieldName, DataSourceName }) =>
        new AppSyncResolver("second", {
          config: {
            ApiId,
            TypeName,
            FieldName,
            DataSourceName,
            Runtime: js,
            Code: code("other"),
          },
        }),
    });
  });

  it("refuses a channel namespace that the API has", async () => {
    const prefix = `${runPrefix}-namespace`;
    await expectConflict({
      prefix,
      first: () =>
        new AppSyncChannelNamespace("first", namespaceExample(prefix)),
      second: ({ ApiId, ChannelNamespaceName }) =>
        new AppSyncChannelNamespace("second", {
          config: { ApiId, ChannelNamespaceName },
        }),
    });
  });

  it("leaves the schema in an API when it moves to another", async () => {
    const name = `${runPrefix}-move`;
    await inDeployment(name, async ({ deploy, apiIdOf }) => {
      const schemaIn = (target: number) =>
        deploy(() => {
          const apis = [1, 2].map(
            (id) =>
              new AppSyncGraphqlApi(`api${id}`, {
                config: {
                  GraphqlApiName: `${name}-${id}`,
                  AuthenticationType: "AWS_IAM",
                },
              }),
          );
          new AppSyncGraphqlSchema("schema", {
            config: {
              ApiId: apis[target]!.outputRef("ApiId"),
              Definition: SCHEMA,
            },
          });
        });
      await schemaIn(0);
      const first = await apiIdOf(SCHEMA_RECORD);
      await schemaIn(1);
      const second = await apiIdOf(SCHEMA_RECORD);
      expect(second).not.toBe(first);
      for (const apiId of [first, second]) {
        expect(await schemaOf(apiId)).toContain("orders: String");
      }
    });
  });
});
