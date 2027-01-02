// Checking level: untested
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { GetStaticIpOutput } from "@notation/blueprints-aws-lightsail";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { lightsailClient } from "./client";
import {
  checkInstanceExists,
  createNamed,
  deleteNamed,
  findNamed,
  makeChanges,
  nameValue,
  optional,
  orNull,
  output,
  required,
  type Change,
} from "./shared";

export type LightsailStaticIpKey = { StaticIpName: string };
export type LightsailStaticIpUpdateParams = { AttachedTo?: string };
export type LightsailStaticIpCreateParams = LightsailStaticIpKey &
  LightsailStaticIpUpdateParams;
export type LightsailStaticIpReadResult = { IpAddress?: string; Arn?: string };

export type LightsailStaticIpSchema = {
  Key: LightsailStaticIpKey;
  CreateParams: LightsailStaticIpCreateParams;
  UpdateParams: LightsailStaticIpUpdateParams;
  ReadResult: LightsailStaticIpReadResult;
};

const NAME = "LightsailStaticIp";

const lightsailStaticIpSchema = resource<LightsailStaticIpSchema>({
  type: "aws/lightsail/LightsailStaticIp",
  provider: "@notation/aws/resources/lightsail",
  deletes: "IP address, which AWS can give to someone else",
  requireCreateResult: true,
  readLagsCreate: true,
  untested: true,
}).defineSchema({
  StaticIpName: {
    ...required,
    primaryKey: true,
    immutable: true,
    value: nameValue,
    rejectReplace: () =>
      "Lightsail can't rename a static IP, and a new one has another address. Set StaticIpName back.",
  },
  /**
   * The name of the instance that gets the address. Without it, deploy leaves
   * an attachment that someone else made as it is.
   */
  AttachedTo: { ...optional, value: nameValue },
  /** The IPv4 address. */
  IpAddress: output,
  Arn: output,
} as const);

/**
 * Untested. Replacement is disabled. A public IPv4 address that stays the same
 * when an instance stops and starts.
 *
 * Follows the blueprint `aws/lightsail/static-ip` at version 1.0.0.
 */
export const LightsailStaticIp = lightsailStaticIpSchema.defineOperations({
  create: async (params, context) => {
    const { StaticIpName } = params;
    if (!createdKey(context)) {
      await createNamed(
        nameOf(StaticIpName),
        () => findStaticIp(StaticIpName),
        () =>
          lightsailClient().allocateStaticIp({ staticIpName: StaticIpName }),
      );
    }
    if (params.AttachedTo === undefined) return;
    await finishCreate(NAME, StaticIpName, context, async (current) => {
      const live = await findStaticIp(StaticIpName);
      if (!live) {
        throw waiting(`Lightsail to allocate ${nameOf(StaticIpName)}`, current);
      }
      await makeChanges(attachment(live, params, undefined), current);
    });
  },

  read: async ({ StaticIpName }, _context, params) => {
    checkCreated(NAME, StaticIpName);
    const live = await readStaticIp(StaticIpName);
    return {
      StaticIpName,
      ...(params?.AttachedTo !== undefined && {
        AttachedTo: orNull(instanceOf(live)),
      }),
      IpAddress: live.ipAddress,
      Arn: live.arn,
    };
  },

  update: async ({ StaticIpName }, _patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await readStaticIp(StaticIpName);
      await makeChanges(attachment(live, params, state.AttachedTo), context);
    }),

  delete: async ({ StaticIpName }, _state, context) =>
    deleteNamed(nameOf(StaticIpName), context, {
      find: () => findStaticIp(StaticIpName),
      remove: () =>
        lightsailClient().releaseStaticIp({ staticIpName: StaticIpName }),
    }),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this LightsailStaticIp would release its IP address, and AWS gives the new one another address."
      : undefined,
});

export type LightsailStaticIpInstance = InstanceType<typeof LightsailStaticIp>;

type LiveStaticIp = GetStaticIpOutput["staticIp"];

const nameOf = (name: string) => `the static IP ${name}`;
const instanceOf = (live: LiveStaticIp) =>
  live.isAttached ? live.attachedTo : undefined;

const findStaticIp = async (staticIpName: string) =>
  (await findNamed(NAME, () => lightsailClient().getStaticIp({ staticIpName })))
    ?.staticIp;

async function readStaticIp(name: string): Promise<LiveStaticIp> {
  const live = await findStaticIp(name);
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

/** `recorded` is the instance that config had before. */
function attachment(
  live: LiveStaticIp,
  { StaticIpName, AttachedTo }: LightsailStaticIpCreateParams,
  recorded: string | undefined,
): Change[] {
  const lightsail = lightsailClient();
  const current = instanceOf(live);
  const misplaced =
    current !== undefined &&
    (AttachedTo === undefined ? current === recorded : current !== AttachedTo);
  return [
    {
      name: `detach ${nameOf(StaticIpName)}`,
      needed: misplaced,
      send: async () => {
        // The address would otherwise stop working for a mistyped name.
        if (AttachedTo !== undefined) await checkInstanceExists(AttachedTo);
        return lightsail.detachStaticIp({ staticIpName: StaticIpName });
      },
    },
    {
      name: `attach ${nameOf(StaticIpName)} to ${AttachedTo}`,
      needed: AttachedTo !== undefined && current !== AttachedTo,
      send: () =>
        lightsail.attachStaticIp({
          staticIpName: StaticIpName,
          instanceName: AttachedTo!,
        }),
    },
  ];
}
