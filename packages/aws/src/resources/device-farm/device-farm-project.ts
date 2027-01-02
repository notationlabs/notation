import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  isUnknownAfterApply,
} from "@notation/resource";
import { scrubError, valueScrubber } from "@notation/utils";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateProjectInput,
  UpdateProjectInput,
  GetProjectOutput,
} from "@notation/blueprints-aws-device-farm";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { deviceFarmClient } from "src/resources/device-farm/client";

export type DeviceFarmProjectKey = {
  Arn: string;
};

export type DeviceFarmProjectCreateParams = {
  ProjectName: string;
  DefaultJobTimeoutMinutes?: number;
  VpcConfig?: v.InferOutput<
    (typeof deviceFarmProjectItems)["VpcConfig"]["value"]
  >;
  ExecutionRoleArn?: string;
};

export type DeviceFarmProjectUpdateParams = {
  ProjectName: string;
  DefaultJobTimeoutMinutes?: number;
  VpcConfig?: v.InferOutput<
    (typeof deviceFarmProjectItems)["VpcConfig"]["value"]
  >;
  ExecutionRoleArn?: string;
};

export type DeviceFarmProjectReadResult = {};

export type DeviceFarmProjectSchema = {
  Key: DeviceFarmProjectKey;
  CreateParams: DeviceFarmProjectCreateParams;
  UpdateParams: DeviceFarmProjectUpdateParams;
  ReadResult: DeviceFarmProjectReadResult;
};

const deviceFarmProject = resource<DeviceFarmProjectSchema>({
  type: "aws/device-farm/DeviceFarmProject",
  provider: "@notation/aws/resources/device-farm",
  deletes: "apps, tests and results of test runs",
  untested: true,
});

const deviceFarmProjectItems = {
  /** The project's ARN. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The project's name.
   *
   * Constraint: 0 to 256 characters
   */
  ProjectName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** Sets the execution timeout value (in minutes) for a project. */
  DefaultJobTimeoutMinutes: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer()),
  },
  /** The VPC security groups and subnets that are attached to a project. */
  VpcConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /**
       * An array of one or more security groups IDs in your Amazon VPC.
       *
       * Constraint: 1 to 5 entries, each entry 1 to 4096 characters, each entry matching ^sg-[0-9a-fA-F]{8,}$
       */
      securityGroupIds: v.array(v.string()),
      /**
       * An array of one or more subnet IDs in your Amazon VPC.
       *
       * Constraint: 1 to 8 entries, each entry 1 to 4096 characters, each entry matching ^subnet-[0-9a-fA-F]{8,}$
       */
      subnetIds: v.array(v.string()),
      /**
       * The ID of the Amazon VPC.
       *
       * Constraint: 1 to 4096 characters, matching \S
       */
      vpcId: v.string(),
    }),
  },
  /**
   * An IAM role to be assumed by the test host for all runs in the project.
   *
   * Constraint: 20 to 2048 characters, matching ^arn:aws:iam::[0-9]{12}:role/.+$
   */
  ExecutionRoleArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
} as const;

const createRequest = (
  params: DeviceFarmProjectCreateParams,
): CreateProjectInput => ({
  name: params.ProjectName,
  defaultJobTimeoutMinutes: params.DefaultJobTimeoutMinutes,
  vpcConfig: params.VpcConfig,
  executionRoleArn: params.ExecutionRoleArn,
});

const updateRequest = (
  key: DeviceFarmProjectKey,
  params: DeviceFarmProjectUpdateParams,
  current: GetProjectOutput["project"],
): UpdateProjectInput => ({
  arn: key.Arn,
  name: params.ProjectName,
  // AWS removes the variables if an update leaves them out, and might do the
  // same with the other settings. Send back what someone else has set.
  defaultJobTimeoutMinutes:
    params.DefaultJobTimeoutMinutes ?? current.defaultJobTimeoutMinutes,
  vpcConfig: params.VpcConfig ?? current.vpcConfig,
  executionRoleArn: params.ExecutionRoleArn ?? current.executionRoleArn,
  // AWS refuses an empty list.
  environmentVariables: current.environmentVariables?.length
    ? current.environmentVariables
    : undefined,
});

const keyRequest = (key: DeviceFarmProjectKey) => ({ arn: key.Arn });

const readParams = (output: NonNullable<GetProjectOutput>) => ({
  ProjectName: output.project?.name,
  DefaultJobTimeoutMinutes: output.project?.defaultJobTimeoutMinutes,
  VpcConfig: output.project?.vpcConfig,
  ExecutionRoleArn: output.project?.executionRoleArn,
});

/**
 * Untested. Replacement is disabled. Groups mobile device tests and sets
 * defaults for their execution.
 *
 * Follows the blueprint `aws/device-farm/project` at version 1.0.0.
 */
export const DeviceFarmProject = deviceFarmProject
  .defineSchema(deviceFarmProjectItems)
  .defineOperations({
    create: async (params) => {
      const deviceFarm = deviceFarmClient();
      try {
        const output = await deviceFarm.createProject(createRequest(params));
        if (
          output == null ||
          output.project.arn == null ||
          output.project.arn === ""
        ) {
          throw new Error(
            "Create did not return Arn. Check the provider before retrying.",
          );
        }
        return { Arn: output.project.arn };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      let output: GetProjectOutput | undefined;
      const deviceFarm = deviceFarmClient();
      try {
        output = await deviceFarm.getProject(keyRequest(key));
      } catch (error) {
        const known = matchError(error, deviceFarm.getProject);
        if (known?.kind !== "not found") {
          throw mapToStandardError(error, { known });
        }
      }
      if (!output) {
        throw new ResourceNotFoundError("DeviceFarmProject was not found");
      }
      return { ...key, ...readParams(output) };
    },

    update: async (key, patch, params) => {
      if (
        "DefaultJobTimeoutMinutes" in patch &&
        params.DefaultJobTimeoutMinutes === undefined
      )
        throw new Error(
          "AWS doesn't document how to remove the timeout. Set it to 150, which is the default, instead.",
        );
      if ("VpcConfig" in patch && params.VpcConfig === undefined)
        throw new Error(
          "AWS doesn't document how to remove the VPC configuration. Set another value instead.",
        );
      if ("ExecutionRoleArn" in patch && params.ExecutionRoleArn === undefined)
        throw new Error(
          "AWS doesn't document how to remove the role. Set another value instead.",
        );
      const deviceFarm = deviceFarmClient();
      let values: string[] = [];
      try {
        const { project } = await deviceFarm.getProject(keyRequest(key));
        if (!project) throw new Error("GetProject returned no project");
        values = (project.environmentVariables ?? []).map(({ value }) => value);
        await deviceFarm.updateProject(updateRequest(key, params, project));
      } catch (error) {
        // AWS can quote a variable of the request, and it can be a secret.
        throw scrubError(mapToStandardError(error), valueScrubber(values));
      }
    },

    delete: async (key) => {
      const deviceFarm = deviceFarmClient();
      try {
        await deviceFarm.deleteProject(keyRequest(key));
      } catch (error) {
        const known = matchError(error, deviceFarm.deleteProject);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace)
        return "Replacing this DeviceFarmProject would delete its apps, tests and results of test runs.";
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      if (
        previous.DefaultJobTimeoutMinutes !== undefined &&
        desired.DefaultJobTimeoutMinutes === undefined
      )
        return "AWS doesn't document how to remove the timeout. Set it to 150, which is the default, instead.";
      if (previous.VpcConfig !== undefined && desired.VpcConfig === undefined)
        return "AWS doesn't document how to remove the VPC configuration. Set another value instead.";
      if (
        previous.ExecutionRoleArn !== undefined &&
        desired.ExecutionRoleArn === undefined
      )
        return "AWS doesn't document how to remove the role. Set another value instead.";
      return undefined;
    },
  });

export type DeviceFarmProjectInstance = InstanceType<typeof DeviceFarmProject>;
