// Checking level: untested

import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
  resource,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
} from "@notation/resource";
import { services } from "src/api/services";

type VariableKey = {
  ProjectId: string;
  EnvironmentId: string;
  ServiceId: string;
  VariableName: string;
};

type VariableValue = { Value: string; SkipDeploys?: boolean };

export type VariableSchema = {
  Key: VariableKey;
  CreateParams: VariableKey & VariableValue;
  UpdateParams: VariableValue;
  ReadResult: {};
};

const keyPart = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  secondaryKey: true,
  value: v.pipe(v.string(), v.nonEmpty()),
} as const;

const variableSchema = resource<VariableSchema>({
  type: "railway/services/Variable",
  provider: "@notation/railway/resources",
  deletes: false,
  // Deploy would otherwise take over a variable that exists already.
  requireCreateResult: true,
  untested: true,
}).defineSchema({
  ProjectId: keyPart,
  EnvironmentId: keyPart,
  ServiceId: keyPart,
  VariableName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(v.string(), v.nonEmpty()),
  },
  /**
   * The value, which can refer to other variables, such as
   * `${{shared.DOMAIN}}`. State doesn't hold it.
   */
  Value: {
    propertyType: "param",
    presence: "required",
    sensitive: true,
    value: v.string(),
  },
  /** Whether a change waits for the next deployment. Otherwise Railway deploys the service again. */
  SkipDeploys: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
} as const);

const keyRequest = (key: VariableKey) => ({
  projectId: key.ProjectId,
  environmentId: key.EnvironmentId,
  serviceId: key.ServiceId,
});

const exists = async (key: VariableKey) => {
  try {
    const variables = await services.variables({
      ...keyRequest(key),
      unrendered: true,
    });
    if (!variables) throw new Error("Railway didn't return the variables");
    return Object.hasOwn(variables, key.VariableName);
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, services.variables),
    });
  }
};

const upsert = (key: VariableKey, params: VariableValue) =>
  services.variableUpsert({
    input: {
      ...keyRequest(key),
      name: key.VariableName,
      value: params.Value,
      skipDeploys: params.SkipDeploys,
    },
  });

/**
 * A variable of a service in one environment.
 *
 * Create refuses a variable that exists already. That can be one that deploy
 * wrote itself, if it lost the answer. But Railway can only write a
 * variable whether or not it exists, so deploy overwrites one that someone else
 * creates between the check and the write.
 *
 * Don't seal the variable. Railway's API doesn't return sealed variables, so
 * deploy would take it for deleted and write it again every time. For the same
 * reason, create can't see a sealed variable with the same name, and overwrites
 * it.
 *
 * Deploy never shows the value, so it doesn't notice a change that someone
 * makes in Railway.
 *
 * Untested. Follows the blueprint `railway/services/variable` at version 1.0.0.
 */
export const Variable = variableSchema.defineOperations({
  create: async (params) => {
    if (await exists(params)) {
      throw new ResourceAlreadyExistsError(
        `The service already has a variable ${params.VariableName}. Delete it in Railway to let deploy manage it. It can be from an earlier deploy that got no answer.`,
      );
    }
    try {
      await upsert(params, params);
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, services.variableUpsert),
      });
    }
  },

  read: async (key) => {
    if (await exists(key)) return key;
    throw new ResourceNotFoundError("Variable was not found");
  },

  update: async (key, _patch, params) => {
    try {
      await upsert(key, params);
    } catch (error) {
      throw mapToStandardError(error, {
        known: matchError(error, services.variableUpsert),
      });
    }
  },

  delete: async (key) => {
    try {
      await services.variableDelete({
        input: { ...keyRequest(key), name: key.VariableName },
      });
    } catch (error) {
      if (!(await exists(key))) return;
      throw mapToStandardError(error, {
        known: matchError(error, services.variableDelete),
      });
    }
  },
});

export type VariableInstance = InstanceType<typeof Variable>;
