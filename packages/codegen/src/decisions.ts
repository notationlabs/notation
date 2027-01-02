import { z } from "zod";

const name = z.string().regex(/^[A-Z][A-Za-z0-9]*$/);
const text = z.string().trim().min(1);
const value = z.union([z.string(), z.number(), z.boolean(), z.array(text)]);
const field = z.strictObject({
  name: name.optional(),
  pattern: text.optional(),
  writeOnly: z.literal(true).optional(),
  required: z.literal(true).optional(),
  text: z.literal(true).optional(),
  external: z.literal(true).optional(),
  default: z.json().optional(),
  omittedWhenUnset: text.optional(),
  clear: z.json().optional(),
  clearByOmission: z.literal(true).optional(),
  rejectClear: text.optional(),
  notSentBack: text.optional(),
  sentBackWith: text.optional(),
  refuseLoss: z.literal(true).optional(),
  rejectReplace: text.optional(),
  keyOnlyEvidence: text.optional(),
  replace: z.literal(true).optional(),
  membersEvidence: text.optional(),
  urlEncoded: z.union([z.literal(false), text]).optional(),
  reformatted: text.optional(),
  filledIn: text.optional(),
  storedAs: z
    .strictObject({ form: z.enum(["html", "lowercase"]), evidence: text })
    .optional(),
  addedMembers: z.record(text, text).optional(),
  resetByUpdate: text.optional(),
});

// Keys are blueprint field paths. Both writers can derive keys, mutability,
// required fields and wire mappings from the same installed blueprint.
export const decisions = z.strictObject({
  blueprint: z.string().regex(/^[a-z0-9-]+\/[\w-]+\/[\w-]+$/),
  level: z.enum(["core", "standard", "untested"]).default("standard"),
  cost: z.literal(true).optional(),
  name: name.optional(),
  blood: z.literal(true).optional(),
  key: z.array(text).min(1).optional(),
  newKeyEvidence: text.optional(),
  replayToken: text.optional(),
  acceptCreateRace: z
    .strictObject({
      createEvidence: text,
      readEvidence: text,
      readByNameEvidence: text.optional(),
    })
    .optional(),
  listEvidence: text.optional(),
  tags: z
    .union([
      z.literal(false),
      z.strictObject({
        resource: text.optional(),
        arn: text.optional(),
        arnEvidence: text.optional(),
        resourceType: text.optional(),
      }),
    ])
    .optional(),
  keyFields: z.array(text).default([]),
  omitRequests: z.array(text).default([]),
  omitFields: z.array(text).default([]),
  omitEvidence: z.record(text, text).default({}),
  sendBack: z.record(text, text).default({}),
  emptyWhenUnset: z.record(text, text).default({}),
  exclusive: z.array(z.tuple([text, text])).default([]),
  secrets: z.record(text, z.boolean()).default({}),
  documents: z.record(text, text).default({}),
  unordered: z.record(text, text).default({}),
  sendValues: z
    .array(
      z.strictObject({
        call: text,
        operation: z.enum(["create", "read", "update", "delete"]).optional(),
        path: text,
        value,
        evidence: text,
      }),
    )
    .default([]),
  applyImmediately: z.boolean().optional(),
  createCall: text.optional(),
  readCall: text.optional(),
  laterReadCalls: z.array(text).min(1).optional(),
  laterReadEvidence: z.record(text, text).default({}),
  readList: text.optional(),
  updateCall: text.optional(),
  updateCalls: z.array(text).optional(),
  leftOutCalls: z.record(text, text).optional(),
  deleteCall: text.optional(),
  beforeDelete: z
    .union([
      z.literal(false),
      z.strictObject({
        call: text,
        when: z.record(text, z.array(text).min(1)),
        send: z.record(text, value).default({}),
        evidence: text,
      }),
    ])
    .optional(),
  deletes: z.union([z.literal(false), text]),
  blocksDeleteOf: z
    .record(z.string().regex(/^[\w-]+\/[\w-]+\/\w+$/), text)
    .default({}),
  rejectReplacement: text.optional(),
  deletionRefused: text.optional(),
  completeList: text.optional(),
  notFoundEvidence: z.union([text, z.literal(false)]).optional(),
  parentCall: text.optional(),
  deletedWhenSet: text.optional(),
  deletedStates: z.record(text, z.array(text)).optional(),
  missingReasons: z.record(text, z.array(text)).optional(),
  waitStates: z.record(text, z.array(text)).optional(),
  failedStates: z.record(text, z.array(text)).optional(),
  waitForDelete: z.boolean().optional(),
  outputs: z.array(text).default([]),
  fields: z.record(text, field).default({}),
  readLagSeconds: z.number().nonnegative().optional(),
  readLagsCreate: z.boolean().optional(),
});

export type Decisions = z.infer<typeof decisions>;
