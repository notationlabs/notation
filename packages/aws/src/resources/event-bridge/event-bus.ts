import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateEventBusInput,
  DescribeEventBusOutput,
} from "@notation/blueprints-aws-eventbridge";
import { eventBridgeClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";

export type EventBusSchema = AwsSchema<{
  Key: { Name: string };
  CreateParams: Pick<CreateEventBusInput, "Name">;
  ReadResult: { Name: string; Arn: string };
}>;

const eventBus = resource<EventBusSchema>({
  type: "aws/eventBridge/EventBus",
  provider: "@notation/aws/resources",
  deletes: false,
});

const eventBusSchema = eventBus.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    value: v.string(),
    // [.\-_A-Za-z0-9], unique per account and Region. A custom bus's name
    // has no `/`, doesn't begin with `aws.` and isn't `default`.
    physicalName: { maxLength: 256, base: nameBase },
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
} as const);

/**
 * A custom event bus. Deploy takes over a bus of the same name that already
 * exists. Delete succeeds when the bus is already gone.
 *
 * Follows the blueprint `aws/eventbridge/event-bus` at version 2.0.1.
 */
export const EventBus = eventBusSchema.defineOperations({
  create: async (params) => {
    try {
      await eventBridgeClient().createEventBus({ Name: params.Name });
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  read: async (key) => describeEventBus(key.Name),

  // DeleteEventBus succeeds when the bus is already gone.
  delete: async (key) => {
    try {
      await eventBridgeClient().deleteEventBus({ Name: key.Name });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },
});

export type EventBusInstance = InstanceType<typeof EventBus>;

const defaultEventBus = resource<EventBusSchema>({
  type: "aws/eventBridge/DefaultEventBus",
  provider: "@notation/aws/resources",
  deletes: false,
});

const defaultEventBusSchema = defaultEventBus.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    value: v.literal("default"),
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
} as const);

/**
 * The account's default event bus, which AWS makes. Notation reads it, so
 * that other resources can use its ARN, and never changes or deletes it.
 *
 * Follows the blueprint `aws/eventbridge/event-bus` at version 2.0.1.
 */
export const DefaultEventBus = defaultEventBusSchema.defineOperations({
  create: async (params) => {
    await describeEventBus(params.Name);
  },
  read: async (key) => describeEventBus(key.Name),
  delete: async () => {},
});

export type DefaultEventBusInstance = InstanceType<typeof DefaultEventBus>;

async function describeEventBus(
  Name: string,
): Promise<{ Name: string; Arn: string }> {
  const eventBridge = eventBridgeClient();
  let output: DescribeEventBusOutput;
  try {
    output = await eventBridge.describeEventBus({ Name });
  } catch (error) {
    const known = matchError(error, eventBridge.describeEventBus);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("EventBridge event bus was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
  return { Name: output.Name!, Arn: output.Arn! };
}
