/**
 * Api.CreatedDate and LambdaIamRole.CreateDate are immutable outputs: the
 * blueprints prove that no update changes them. The SDK parses each read into
 * a new Date, so only the instant stays the same.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GetRoleOutput } from "@notation/blueprints-aws-iam";
import {
  createPlan,
  runOperation,
  toEmitStep,
  updateResourceOperation,
  type PersistState,
  type StepRunner,
} from "@notation/reconciler";
import type { BaseResource, DurableObject } from "@notation/resource";
import { MemoryStateBackend } from "@notation/state";
import { apiGatewayV2Client, iamClient } from "src/resources/utils/aws-clients";
import { Api } from "src/resources/api-gateway/api";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import { lambdaTrustPolicy } from "src/resources/templates/iam.policy";
import { awsSession } from "../aws-session";

vi.mock("src/resources/context", () => ({
  getAwsAccountId: async () => "123456789012",
}));

const created = "2026-07-22T00:00:00.000Z";

const stepRunner: StepRunner = {
  run: async function* (_key: string, fn: () => unknown) {
    return await fn();
  } as StepRunner["run"],
  effect: async function* (
    _key: string,
    descriptor: { effectId: string; perform(id: string): Promise<unknown> },
  ) {
    return await descriptor.perform(descriptor.effectId);
  } as unknown as StepRunner["effect"],
  delay: async function* () {},
  scope: () => stepRunner,
};

afterEach(() => {
  vi.restoreAllMocks();
});

function role(read: Partial<GetRoleOutput["Role"]> = {}): BaseResource {
  const iam = iamClient();
  vi.spyOn(iam, "getRole").mockImplementation(
    async () =>
      ({
        Role: {
          Path: "/",
          RoleName: "app-role",
          RoleId: "AROAEXAMPLEID",
          Arn: "arn:aws:iam::123456789012:role/app-role",
          CreateDate: new Date(created),
          AssumeRolePolicyDocument: encodeURIComponent(
            JSON.stringify(lambdaTrustPolicy),
          ),
          MaxSessionDuration: 3600,
          Description: "new",
          ...read,
        },
      }) as GetRoleOutput,
  );
  vi.spyOn(iam, "updateRole").mockResolvedValue({} as any);
  return new LambdaIamRole("role", { config: { Description: "new" } as any });
}

function api(read: Record<string, unknown> = {}): BaseResource {
  const client = apiGatewayV2Client();
  vi.spyOn(client, "getApi").mockImplementation(
    async () =>
      ({
        ApiId: "api-1",
        ApiEndpoint: "https://api-1.execute-api.eu-west-2.amazonaws.com",
        CreatedDate: new Date(created),
        Name: "app",
        ProtocolType: "HTTP",
        RouteSelectionExpression: "$request.method $request.path",
        Description: "new",
        ...read,
      }) as Awaited<ReturnType<typeof client.getApi>>,
  );
  vi.spyOn(client, "updateApi").mockResolvedValue({} as any);
  return new Api("api", {
    config: { ProtocolType: "HTTP", Description: "new" } as any,
  });
}

/** Records the resource as created, with the outputs that a read returns. */
async function recorded(resource: BaseResource, key: DurableObject) {
  const output = { ...(await resource.read!(key as any)), ...key };
  const params = { ...(await resource.getParams()), Description: "old" };
  return { params, output: { ...params, ...output } as DurableObject };
}

/** Updates the resource, from a record whose outputs `before` overrides. */
async function update(
  resource: BaseResource,
  key: DurableObject,
  before: DurableObject = {},
) {
  const { params, output: read } = await recorded(resource, key);
  const output = { ...read, ...before };
  resource.setOutput(output);
  const persist = vi.fn<PersistState>(async function* () {});
  await runOperation(
    updateResourceOperation(stepRunner, {
      resource,
      resourceParams: { ...(await resource.getParams()), ...key },
      persistedOutput: output,
      patch: { Description: "new" },
      recordedParams: params,
      dependsOn: [],
      persist,
      emit: toEmitStep(() => {}),
    }),
  );
  return persist.mock.calls.at(-1)![0]!;
}

const cases = [
  {
    name: "LambdaIamRole.CreateDate",
    field: "CreateDate",
    make: role,
    key: { RoleName: "app-role" },
    names: { RoleName: "app-role" },
  },
  {
    name: "Api.CreatedDate",
    field: "CreatedDate",
    make: api,
    key: { ApiId: "api-1" },
    names: { Name: "app" },
  },
] as const;

describe.each(cases)("$name", ({ field, make, key, names }) => {
  it("is an output that ~state can read", () => {
    expect(() => make()["~state"].outputRef(field)).not.toThrow();
  });

  it("lets an update succeed when the read returns a new Date of the same instant", async () => {
    const resource = make();
    const { output } = await update(resource, key);
    expect(output[field]).toEqual(new Date(created));
    expect(output[field]).toBeInstanceOf(Date);
  });

  it("fails an update whose read returns another instant, naming the output", async () => {
    const resource = make();
    const { params, output } = await recorded(resource, key);
    output[field] = new Date("2026-07-21T00:00:00.000Z");
    resource.setOutput(output);
    await expect(
      runOperation(
        updateResourceOperation(stepRunner, {
          resource,
          resourceParams: { ...(await resource.getParams()), ...key },
          persistedOutput: output,
          patch: { Description: "new" },
          recordedParams: params,
          dependsOn: [],
          persist: async function* () {},
          emit: toEmitStep(() => {}),
        }),
      ),
    ).rejects.toThrow(`only a replace changes them: ${field}`);
  });

  it("plans no change when a drift read returns the same instant", async () => {
    const resource = make();
    const params = { ...(await resource.getParams()), ...names };
    const output = { ...(await resource.read!(key as any)), ...key };
    const plan = await createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [resource],
      state: new MemoryStateBackend({
        [resource.id]: {
          version: 1,
          id: resource.id,
          type: (resource.constructor as unknown as { type: string }).type,
          provider: "test",
          config: {},
          params,
          output: { ...output, ...params },
          lastOperation: "create",
          lastOperationAt: created,
        },
      }),
    });
    expect(plan.nodes[0]).toMatchObject({ decision: "noop" });
  });
});

describe("LambdaIamRole.RoleLastUsed, a timestamp that changes without a replace", () => {
  it("is an output that ~state refuses", () => {
    expect(() => role()["~state"].outputRef("RoleLastUsed")).toThrow(
      "only a replace changes",
    );
  });

  it("lets an update change it", async () => {
    const resource = role({
      RoleLastUsed: { LastUsedDate: new Date("2026-08-01T00:00:00.000Z") },
    });
    const { output } = await update(
      resource,
      { RoleName: "app-role" },
      { RoleLastUsed: { LastUsedDate: new Date("2026-07-30T00:00:00.000Z") } },
    );
    expect(output.RoleLastUsed).toEqual({
      LastUsedDate: new Date("2026-08-01T00:00:00.000Z"),
    });
  });
});
