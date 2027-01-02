import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import { EC2FlowLog, EC2VpcEndpoint } from "src/resources/ec2";
import { awsFailure, fails } from "../mock-client";

const mock = await vi.hoisted(async () =>
  (await import("../mock-client")).mockClient(),
);
const { answers, names, inputs } = mock;
vi.mock("src/resources/ec2/client", () => ({ ec2Client: () => mock.client }));

beforeEach(() => mock.reset());

const none = {} as any;
const missing = awsFailure("gone", { kind: "not found" });

describe("EC2VpcEndpoint", () => {
  const key = { VpcEndpointId: "vpce-1" };
  const config = {
    VpcId: "vpc-1",
    ServiceName: "com.amazonaws.eu-west-2.s3",
    RouteTableIds: ["rtb-2", "rtb-1"],
  };
  const endpoint = new EC2VpcEndpoint("s3", { config });
  const live = (changes: object = {}) => ({
    ...key,
    State: "available",
    RouteTableIds: ["rtb-1", "rtb-2"],
    SubnetIds: [],
    Groups: [],
    IpAddressType: "ipv4",
    DnsOptions: { DnsRecordIpType: "service-defined" },
    PrivateDnsEnabled: false,
    PolicyDocument: JSON.stringify({
      Version: "2008-10-17",
      Statement: [
        { Effect: "Allow", Principal: "*", Action: "*", Resource: "*" },
      ],
    }),
    Tags: [],
    ...changes,
  });
  const reads = (changes?: object) => {
    answers.describeVpcEndpoints = () => ({ VpcEndpoints: [live(changes)] });
  };
  const policy = {
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: "*" as const,
        Action: ["s3:GetObject"],
        Resource: "*",
      },
    ],
  };
  const read = (params: any = config) => endpoint.read!(key, undefined, params);
  const update = (params: any, patch = params, context?: any) =>
    endpoint.update!(key, patch, params, none, context);

  it("reads no difference from EC2's defaults", async () => {
    reads();
    await expect(read()).resolves.toMatchObject({
      PolicyDocument: null,
      RouteTableIds: config.RouteTableIds,
      SubnetIds: [],
      IpAddressType: undefined,
      DnsOptions: undefined,
      PrivateDnsEnabled: undefined,
      State: "available",
    });
  });

  it("sees a policy that EC2 wrote in its own way as the same", async () => {
    const [statement] = policy.Statement;
    reads({
      PolicyDocument: JSON.stringify({
        ...policy,
        Statement: [{ ...statement, Action: "s3:GetObject" }],
      }),
    });
    await expect(
      read({ ...config, PolicyDocument: policy }),
    ).resolves.toMatchObject({ PolicyDocument: policy });
    await expect(read()).resolves.not.toMatchObject({ PolicyDocument: null });
  });

  it("waits for a new endpoint, and fails for one that was refused", async () => {
    reads({ State: "pending" });
    await expect(read()).rejects.toSatisfy(ResourceOperationPendingError.is);
    reads({ State: "pendingAcceptance" });
    await expect(read()).resolves.toMatchObject({ State: "pendingacceptance" });
    reads({ State: "rejected", LastError: { Message: "not allowed" } });
    await expect(read()).rejects.toThrow(/rejected.*not allowed/);
  });

  it("only adds and removes what differs", async () => {
    reads();
    const params = {
      ...config,
      RouteTableIds: ["rtb-2", "rtb-3"],
      PolicyDocument: policy,
    };
    await expect(update(params)).rejects.toThrow(/Waiting/);
    expect(inputs("modifyVpcEndpoint")).toEqual([
      {
        ...key,
        AddRouteTableIds: ["rtb-3"],
        RemoveRouteTableIds: ["rtb-1"],
        PolicyDocument: JSON.stringify(policy),
      },
    ]);
  });

  it("resets the policy when the config no longer has one", async () => {
    reads({ PolicyDocument: JSON.stringify(policy) });
    await expect(update(config, { PolicyDocument: null })).rejects.toThrow(
      /Waiting/,
    );
    expect(inputs("modifyVpcEndpoint")).toEqual([
      { ...key, ResetPolicy: true },
    ]);
  });

  it("changes the tags after the wait, and doesn't modify again", async () => {
    reads();
    await update({ ...config, Tags: { Name: "s3" } }, undefined, {
      updated: true,
    });
    expect(names()).toEqual(["describeVpcEndpoints", "createTags"]);
  });

  it("fails if EC2 lists the endpoint as not deleted", async () => {
    const answer = (Code: string) => () => ({
      Unsuccessful: [{ Error: { Code, Message: "in use" } }],
    });
    answers.deleteVpcEndpoints = answer("DependencyViolation");
    await expect(endpoint.delete(key, none)).rejects.toThrow(/in use/);
    answers.deleteVpcEndpoints = answer("InvalidVpcEndpoint.NotFound");
    answers.describeVpcEndpoints = fails(missing);
    await endpoint.delete(key, none);
  });

  it("waits until the endpoint is gone, and deletes it once", async () => {
    reads({ State: "deleting" });
    const error = await endpoint.delete(key, none).catch((caught) => caught);
    expect(ResourceOperationPendingError.is(error)).toBe(true);
    answers.describeVpcEndpoints = fails(missing);
    await endpoint.delete(key, none, error.callbackContext);
    expect(inputs("deleteVpcEndpoints")).toHaveLength(1);
  });

  it("refuses a replacement, and a removal that EC2 can't reset", () => {
    const reject = (previous: object, desired: object, replace = false) =>
      (endpoint as BaseResource).rejectChange!(previous, desired, {
        replace,
      } as any);
    expect(reject(config, config, true)).toMatch(/cut off its traffic/);
    expect(reject({ ...config, PrivateDnsEnabled: true }, config)).toMatch(
      /PrivateDnsEnabled/,
    );
    expect(reject({ ...config, PolicyDocument: policy }, config)).toBe(
      undefined,
    );
  });
});

describe("EC2FlowLog", () => {
  const key = { FlowLogId: "fl-1" };
  const config = {
    ResourceId: "vpc-1",
    ResourceType: "VPC" as const,
    TrafficType: "REJECT" as const,
    LogDestinationType: "s3" as const,
    LogDestination: "arn:aws:s3:::acme-flow-logs",
  };
  const flowLog = new EC2FlowLog("vpc", { config });

  it("is untested, so deploy never replaces it", () => {
    expect(flowLog.untested).toBe(true);
  });

  it("creates one flow log with its tags", async () => {
    answers.createFlowLogs = () => ({ FlowLogIds: ["fl-1"] });
    await expect(
      flowLog.create({ ...config, Tags: { Name: "vpc" } }),
    ).resolves.toEqual(key);
    const { ResourceId, ...rest } = config;
    expect(inputs("createFlowLogs")).toEqual([
      {
        ...rest,
        ResourceIds: [ResourceId],
        TagSpecifications: [
          {
            ResourceType: "vpc-flow-log",
            Tags: [{ Key: "Name", Value: "vpc" }],
          },
        ],
      },
    ]);
  });

  it.each([
    ["FlowLogAlreadyExists", /already has a flow log.*only if it is yours/],
    ["LogDestinationNotFound", /couldn't create.*LogDestinationNotFound/],
  ])("fails for the listed failure %s", async (Code, message) => {
    answers.createFlowLogs = () => ({
      FlowLogIds: [],
      Unsuccessful: [{ ResourceId: "vpc-1", Error: { Code, Message: "no" } }],
    });
    await expect(flowLog.create(config)).rejects.toThrow(message);
  });

  it("succeeds if the flow log is already gone", async () => {
    answers.deleteFlowLogs = fails(missing);
    await flowLog.delete(key, none);
    answers.deleteFlowLogs = () => ({
      Unsuccessful: [{ Error: { Code: "InvalidFlowLogId.NotFound" } }],
    });
    await flowLog.delete(key, none);
    answers.deleteFlowLogs = () => ({
      Unsuccessful: [{ Error: { Code: "Other", Message: "no" } }],
    });
    await expect(flowLog.delete(key, none)).rejects.toThrow(/couldn't delete/);
  });
});
