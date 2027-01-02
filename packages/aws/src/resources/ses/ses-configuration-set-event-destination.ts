// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type { DescribeConfigurationSetOutput } from "@notation/blueprints-aws-ses";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { sesCalls, takenMessage } from "./calls";
import { sesClient } from "./client";
import { SESConfigurationSet } from "./ses-configuration-set";

const values = (
  await optionalPackage(
    "ses",
    () =>
      import("@notation/blueprints-aws-ses/configuration-set-event-destination"),
  )
).values;

const NAME = "SESConfigurationSetEventDestination";

const name = (what: string) =>
  v.pipe(
    v.string(),
    v.regex(
      /^[A-Za-z0-9_-]{1,64}$/,
      `Expected ${what} of 1 to 64 letters, digits, hyphens and underscores`,
    ),
  );
const text = v.pipe(v.string(), v.minLength(1));

const destinations = {
  KinesisFirehoseDestination: v.strictObject({
    /** The role with which SES writes to the stream. */
    IAMRoleARN: text,
    DeliveryStreamARN: text,
  }),
  CloudWatchDestination: v.strictObject({
    DimensionConfigurations: v.pipe(
      v.array(
        v.strictObject({
          DimensionName: v.pipe(
            v.string(),
            v.regex(
              /^[A-Za-z0-9_:-]{1,256}$/,
              "Expected 1 to 256 letters, digits and _ - :",
            ),
          ),
          /** Where SES finds the value of the dimension. */
          DimensionValueSource: v.picklist(
            values[
              "CloudWatchDestination.DimensionConfigurations[].DimensionValueSource"
            ],
          ),
          /** The value for an email without one. */
          DefaultDimensionValue: v.pipe(
            v.string(),
            v.regex(
              /^[A-Za-z0-9_@.-]{1,256}$/,
              "Expected 1 to 256 letters, digits and _ - @ .",
            ),
          ),
        }),
      ),
      v.minLength(1),
      v.maxLength(10),
    ),
  }),
  SNSDestination: v.strictObject({ TopicARN: text }),
};

type Destinations = {
  [name in keyof typeof destinations]?: v.InferOutput<
    (typeof destinations)[name]
  >;
};
type EventType = (typeof values)["MatchingEventTypes"][number];

const DESTINATIONS = Object.keys(destinations) as (keyof Destinations)[];

export type SESConfigurationSetEventDestinationKey = {
  ConfigurationSetName: string;
  Name: string;
};

export type SESConfigurationSetEventDestinationUpdateParams = Destinations & {
  Enabled?: boolean;
  MatchingEventTypes: EventType[];
};

export type SESConfigurationSetEventDestinationCreateParams =
  SESConfigurationSetEventDestinationKey &
    SESConfigurationSetEventDestinationUpdateParams;

export type SESConfigurationSetEventDestinationSchema = {
  Key: SESConfigurationSetEventDestinationKey;
  CreateParams: SESConfigurationSetEventDestinationCreateParams;
  UpdateParams: SESConfigurationSetEventDestinationUpdateParams;
  ReadResult: {};
};

const destination = <K extends keyof Destinations>(name: K) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: destinations[name],
  }) as const;

/**
 * Untested. Replacement is disabled. Sends the events of the emails of a
 * configuration set to CloudWatch, Firehose or SNS. Create fails if the set
 * already has a destination with the name.
 *
 * Follows the blueprint `aws/ses/configuration-set-event-destination` at
 * version 1.0.0.
 */
export const SESConfigurationSetEventDestination =
  resource<SESConfigurationSetEventDestinationSchema>({
    type: "aws/ses/SESConfigurationSetEventDestination",
    provider: "@notation/aws/resources/ses",
    deletes: false,
    untested: true,
    requireCreateResult: true,
    // The destination belongs to the set, and is lost with it.
    blocksDeleteOf: [SESConfigurationSet.type],
  })
    .defineSchema({
      ConfigurationSetName: {
        propertyType: "param",
        presence: "required",
        secondaryKey: true,
        immutable: true,
        value: name("the name of a configuration set"),
      },
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: name("a name"),
      },
      /** Whether SES sends the events. It sends none by default. */
      Enabled: {
        propertyType: "param",
        presence: "optional",
        value: v.boolean(),
        default: false,
      },
      /** The events to send. */
      MatchingEventTypes: {
        propertyType: "param",
        presence: "required",
        value: v.pipe(
          v.array(v.picklist(values.MatchingEventTypes)),
          v.minLength(1),
          v.check(
            (types) => new Set(types).size === types.length,
            "Expected each event once",
          ),
        ),
      },
      KinesisFirehoseDestination: destination("KinesisFirehoseDestination"),
      CloudWatchDestination: destination("CloudWatchDestination"),
      SNSDestination: destination("SNSDestination"),
    } as const)
    .defineOperations({
      create: async ({ ConfigurationSetName, ...params }) => {
        const EventDestination = destinationRequest(params);
        await sesCalls.create(
          () =>
            sesClient().createConfigurationSetEventDestination({
              ConfigurationSetName,
              EventDestination,
            }),
          takenMessage(
            `The event destination ${params.Name}`,
            `in the configuration set ${ConfigurationSetName}`,
          ),
        );
      },

      read: async (key, _context, params) => {
        const live = await readDestination(key);
        return {
          ...key,
          Enabled: live.Enabled ?? false,
          MatchingEventTypes: (inConfigForm(
            params?.MatchingEventTypes,
            live.MatchingEventTypes,
          ) ?? live.MatchingEventTypes) as EventType[],
          ...Object.fromEntries(
            DESTINATIONS.filter((name) => params?.[name] !== undefined).map(
              (name) => [name, inConfigForm(params?.[name], live[name])],
            ),
          ),
        };
      },

      // The request has every field of the destination.
      update: async ({ ConfigurationSetName, Name }, _patch, params) => {
        const EventDestination = destinationRequest({ ...params, Name });
        await sesCalls.change(() =>
          sesClient().updateConfigurationSetEventDestination({
            ConfigurationSetName,
            EventDestination,
          }),
        );
      },

      delete: async ({ ConfigurationSetName, Name }) => {
        await sesCalls.remove(
          () =>
            sesClient().deleteConfigurationSetEventDestination({
              ConfigurationSetName,
              EventDestinationName: Name,
            }),
          "",
        );
      },

      rejectChange: (_previous, desired) =>
        !desired || isUnknownAfterApply(desired)
          ? undefined
          : wrongDestinations(desired),
    });

export type SESConfigurationSetEventDestinationInstance = InstanceType<
  typeof SESConfigurationSetEventDestination
>;

function wrongDestinations(params: Destinations): string | undefined {
  const set = DESTINATIONS.filter((name) => params[name] !== undefined);
  return set.length === 1
    ? undefined
    : `An event destination needs exactly one of ${DESTINATIONS.join(", ")}, but the config has ${set.join(" and ") || "none"}.`;
}

function destinationRequest(
  params: SESConfigurationSetEventDestinationUpdateParams & { Name: string },
) {
  const problem = wrongDestinations(params);
  if (problem) throw new Error(problem);
  return {
    Name: params.Name,
    Enabled: params.Enabled ?? false,
    MatchingEventTypes: params.MatchingEventTypes,
    KinesisFirehoseDestination: params.KinesisFirehoseDestination,
    CloudWatchDestination: params.CloudWatchDestination,
    SNSDestination: params.SNSDestination,
  };
}

type LiveDestination =
  DescribeConfigurationSetOutput["EventDestinations"][number];

/** SES has no call for one destination, but the set lists all of them. */
async function readDestination({
  ConfigurationSetName,
  Name,
}: SESConfigurationSetEventDestinationKey): Promise<LiveDestination> {
  const { EventDestinations } = await sesCalls.read(NAME, () =>
    sesClient().describeConfigurationSet({
      ConfigurationSetName,
      ConfigurationSetAttributeNames: ["eventDestinations"],
    }),
  );
  const live = EventDestinations?.find((entry) => entry.Name === Name);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}
