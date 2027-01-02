import { createRequire } from "node:module";
import { STSClient } from "@aws-sdk/client-sts";
import { afterEach, beforeEach, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  createPlan,
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { awsSession } from "../aws-session";
import {
  RDSDBCluster,
  RDSDBClusterParameterGroup,
  RDSDBInstance,
  RDSDBParameterGroup,
  RDSOptionGroup,
} from "src/resources/rds";

// Runs whole deploys against a fake RDS, because the engine decides what an
// interrupted create owns. The fake replaces the `send` of the SDK's client,
// so that the errors are matched as those of RDS are.
const require = createRequire(import.meta.url);
const { RDSClient } = createRequire(
  require.resolve("@notation/blueprints-aws-rds"),
)("@aws-sdk/client-rds");

const scope = { app: "shop", stage: "dev" };

export type Answers = Record<string, (input: any) => unknown>;

export const refusal = (code: string, status = 400, message = code) =>
  Object.assign(new Error(message), {
    name: code,
    $metadata: { httpStatusCode: status },
  });

export const throttled = () =>
  refusal("ThrottlingException", 400, "Rate exceeded");

export const arnOf = (kind: string, name: string) =>
  `arn:aws:rds:us-west-2:123456789012:${kind}:${name}`;

type Tag = { Key: string; Value: string };

export function rdsDeploys(answers: () => Answers) {
  let runtime: NodeDurableRuntime;
  let executions = 0;
  let handlers: Answers;
  const fake = {
    /** The calls that change something, with their inputs. */
    writes: [] as [call: string, input: any][],
    calls: () => fake.writes.map(([call]) => call),
    /** The tags of each ARN. */
    tags: new Map<string, Tag[]>(),
    events: [] as ReconcilerEvent[],
    deploy: (declare: () => void) => run("deploy", declare),
    destroy: () => run("destroy", () => {}),
    plan: async (declare: () => void) => {
      const { resources } = await collectResourceGraph(declare, { scope });
      return createPlan({
        ...awsSession,
        ...scope,
        resources,
        state: runtime.state,
        registry,
        driftDetection: true,
      });
    },
    record: (id: string) => runtime.state.get(id),
    records: () => runtime.state.values(),
  };
  const registry = createResourceRegistry([
    RDSDBCluster,
    RDSDBClusterParameterGroup,
    RDSDBInstance,
    RDSDBParameterGroup,
    RDSOptionGroup,
  ]);

  async function run(workflowId: "deploy" | "destroy", declare: () => void) {
    const { resources } = await collectResourceGraph(declare, { scope });
    const options = {
      runtime,
      resources,
      registry,
      emit: (event: ReconcilerEvent) => void fake.events.push(event),
      executionId: `${workflowId}-${++executions}`,
    };
    await (workflowId === "deploy"
      ? runHoldingDeployment({
          ...options,
          workflowId,
          params: { driftDetection: true, approval: "all" },
        })
      : runHoldingDeployment({
          ...options,
          workflowId,
          params: { approval: "all" },
        }));
  }

  beforeEach(() => {
    // Ends each wait of deploy at once.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    vi.setTimerTickMode("nextTimerAsync");
    vi.stubEnv("AWS_PROFILE", undefined);
    vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
    vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
    // Deploy checks the account with the built package, which shares this client.
    vi.spyOn(STSClient.prototype, "send").mockImplementation(async () => ({
      Account: "123456789012",
      Arn: "arn:aws:iam::123456789012:user/test",
    }));
    fake.writes = [];
    fake.events = [];
    fake.tags = new Map();
    handlers = {
      ListTagsForResource: ({ ResourceName }) => ({
        TagList: fake.tags.get(ResourceName) ?? [],
      }),
      AddTagsToResource({ ResourceName, Tags }) {
        fake.tags.set(ResourceName, [
          ...(fake.tags.get(ResourceName) ?? []).filter(
            ({ Key }) => !Tags.some((tag: Tag) => tag.Key === Key),
          ),
          ...Tags,
        ]);
      },
      RemoveTagsFromResource({ ResourceName, TagKeys }) {
        fake.tags.set(
          ResourceName,
          (fake.tags.get(ResourceName) ?? []).filter(
            ({ Key }) => !TagKeys.includes(Key),
          ),
        );
      },
      ...answers(),
    };
    runtime = new NodeDurableRuntime({
      deployment: scope,
      databasePath: ":memory:",
    });
    vi.spyOn(RDSClient.prototype, "send").mockImplementation((async (
      command: any,
    ) => {
      const call = command.constructor.name.replace(/Command$/, "");
      // The SDK leaves undefined members out of the request.
      const input = JSON.parse(JSON.stringify(command.input));
      if (!/^(List|Describe)/.test(call)) fake.writes.push([call, input]);
      return structuredClone((await handlers[call]!(input)) ?? {});
    }) as any);
  });

  afterEach(() => {
    runtime.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  return fake;
}
