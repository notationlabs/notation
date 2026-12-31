import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { decideDriftAction } from "@notation/reconciler";
import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
} from "@notation/resource";
import { EventBridgeRule } from "src/resources/event-bridge";
import { describeE2e, region, runPrefix } from "../e2e";

// Calls the rule's operations directly, so that the test touches only the
// one rule that it creates. The rule is disabled, and its targets don't
// exist, which PutTargets doesn't check.
describeE2e("EventBridgeRule", () => {
  let busArn: string;
  let rule: InstanceType<typeof EventBridgeRule>;
  let params: any;
  let key: { Name: string; EventBusName: string };

  function declare(ScheduleExpression: string) {
    const arn = (service: string, resource: string) =>
      busArn
        .replace(":events:", `:${service}:`)
        .replace("event-bus/default", resource);
    const queue = arn("sqs", `${runPrefix}-missing`);
    return new EventBridgeRule("rule-e2e", {
      config: {
        Name: `${runPrefix}-rule`,
        // DescribeRule returns the bus's name for a rule set by the ARN.
        EventBusName: busArn,
        ScheduleExpression,
        State: "DISABLED",
        Targets: [
          { Id: "b", Arn: queue },
          { Id: "a", Arn: queue, RetryPolicy: { MaximumRetryAttempts: 0 } },
          { Id: "B", Arn: queue },
          {
            Id: "_ecs",
            Arn: arn("ecs", `cluster/${runPrefix}-missing`),
            RoleArn: arn("iam", `role/${runPrefix}-missing`).replace(
              /:iam:[^:]*:/,
              ":iam::",
            ),
            EcsParameters: {
              TaskDefinitionArn: arn(
                "ecs",
                `task-definition/${runPrefix}-missing:1`,
              ),
            },
          },
        ],
      } as any,
      dependencies: { lambda: { outputRef() {} } as any },
    });
  }

  /** What a deploy that changes nothing in config decides. */
  async function secondDeploy() {
    const output = await rule.read!(key);
    return decideDriftAction({
      resource: rule,
      params,
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    }).decision;
  }

  beforeAll(async () => {
    const { Account } = await new STSClient({ region }).send(
      new GetCallerIdentityCommand({}),
    );
    busArn = `arn:aws:events:${region}:${Account}:event-bus/default`;
    rule = declare("rate(1 day)");
    params = await rule.getParams();
    key = { Name: params.Name, EventBusName: params.EventBusName };
  });

  afterAll(async () => {
    if (key) await rule.delete(key, {} as any);
  });

  it("creates a scheduled rule, which a second deploy doesn't change", async () => {
    await rule.create(params);

    await expect(secondDeploy()).resolves.toBe("noop");
  });

  it("refuses to create a rule that exists", async () => {
    await expect(rule.create(params)).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("updates the schedule and removes a target", async () => {
    params = await declare("rate(2 days)").getParams();
    params.Targets = params.Targets.filter(({ Id }: any) => Id !== "B");

    await rule.update!(key, params, params, {} as any);

    await expect(rule.read!(key)).resolves.toMatchObject({
      ScheduleExpression: "rate(2 days)",
      Targets: [{ Id: "_ecs" }, { Id: "a" }, { Id: "b" }],
    });
    await expect(secondDeploy()).resolves.toBe("noop");
  });

  it("deletes the rule, and deletes one that is gone without an error", async () => {
    await rule.delete(key, {} as any);

    await expect(rule.read!(key)).rejects.toSatisfy(ResourceNotFoundError.is);
    await expect(rule.delete(key, {} as any)).resolves.toBeUndefined();
  });
});
