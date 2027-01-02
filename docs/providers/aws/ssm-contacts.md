# Incident Manager contacts

Incident Manager, a part of AWS Systems Manager, calls people when something breaks. These resources manage how to reach a contact, who is on call, and exceptions to the schedule.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                         | Manages                                      | Status       |
| :---------------------------------------------------------------------------- | :------------------------------------------- | :----------- |
| [`SystemsManagerIncidentManagerContactsContactChannel`](#contact-channel)     | A phone number or email address of a contact | **Untested** |
| [`SystemsManagerIncidentManagerContactsRotation`](#rotation)                  | The people who take turns to be on call      | **Untested** |
| [`SystemsManagerIncidentManagerContactsRotationOverride`](#rotation-override) | Other people on call for some time           | **Untested** |

Incident Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ssm-contacts")
```

Import the classes from the path of the service, `@notation/aws/resources/ssm-contacts`.

**AWS closed Incident Manager to new customers on November 7, 2025.** Accounts that already use it can continue.

Notation has no resource for contacts, escalation plans or on-call schedules. Create them outside Notation and pass their ARNs.

## Contact channel

```ts [infra/on-call.ts]
import { SystemsManagerIncidentManagerContactsContactChannel } from "@notation/aws/resources/ssm-contacts";

const ana = "arn:aws:ssm-contacts:eu-west-1:123456789012:contact/ana";
const ben = "arn:aws:ssm-contacts:eu-west-1:123456789012:contact/ben";

export const email = new SystemsManagerIncidentManagerContactsContactChannel(
  "on-call:ana-email",
  {
    config: {
      ContactArn: ana,
      Name: "Work email",
      Type: "EMAIL",
      DeliveryAddress: { SimpleAddress: "ana@example.com" },
    },
  },
);
```

`Type` is `"EMAIL"`, `"SMS"` or `"VOICE"`. A phone number starts with `+` and the country code. `Name` and `DeliveryAddress` can change. Notation saves the address in the state as plain text.

**AWS doesn't use a channel until someone activates it** with the code that it sends. Set `DeferActivation` to `true` to send the code later. Deploy doesn't activate a channel, or notice if it isn't active.

After a destroy, the contact's plan still names the channel, and Incident Manager skips that stage.

## Rotation

This puts a new person on call every Monday at 9:00:

```ts [infra/on-call.ts]
import { SystemsManagerIncidentManagerContactsRotation } from "@notation/aws/resources/ssm-contacts";

export const weekly = new SystemsManagerIncidentManagerContactsRotation(
  "on-call:weekly",
  {
    config: {
      Name: "weekly",
      ContactIds: [ana, ben],
      TimeZoneId: "Europe/Dublin",
      Recurrence: {
        NumberOfOnCalls: 1,
        RecurrenceMultiplier: 1,
        WeeklySettings: [
          { DayOfWeek: "MON", HandOffTime: { HourOfDay: 9, MinuteOfHour: 0 } },
        ],
      },
    },
  },
);
```

People take turns in the order of `ContactIds`. Everything except `Name` can change, and a change can affect overrides that exist. Deploy refuses to remove `StartTime` after you set it.

To use the rotation, add its output `RotationArn` to an on-call schedule outside Notation. **Destroying a rotation removes it from every schedule.**

**`Recurrence.ShiftCoverages` is left out**, so you can't limit a rotation to some hours of the day, and deploy refuses it in the config. Don't set it in AWS either, because the next update by deploy can reset it.

`Tags` is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code.

## Rotation override

```ts [infra/on-call.ts]
import { SystemsManagerIncidentManagerContactsRotationOverride } from "@notation/aws/resources/ssm-contacts";

export const holiday =
  new SystemsManagerIncidentManagerContactsRotationOverride("on-call:holiday", {
    config: {
      RotationId: weekly.outputRef("RotationArn"),
      NewContactIds: [ben],
      StartTime: new Date("2027-04-05T08:00:00Z"),
      EndTime: new Date("2027-04-12T08:00:00Z"),
    },
  });
```

Nothing in an override can change. Destroying it puts the people of the rotation back on call.

## Permissions

Deploy needs the `Create`, `Get` and `Delete` actions of each class that you use, such as `ssm-contacts:CreateRotation`, and `UpdateContactChannel` and `UpdateRotation`. For the tags of a rotation it needs `TagResource`, `UntagResource` and `ListTagsForResource`.
