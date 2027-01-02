import * as v from "valibot";
import type { ErrorEntry } from "@notation/blueprints-core";
import { CloudflareError } from "@notation/blueprints-cloudflare";
import type {
  CreatePolicyInput,
  GetPolicyOutput,
} from "@notation/blueprints-cloudflare/access";
import {
  values,
  type PolicyDecision,
} from "@notation/blueprints-cloudflare/access/policy";
import { errorsOf } from "src/api/errors";
import { isPending } from "src/resources/is-pending";
import {
  lostSettings,
  ownSettings,
  refuseLostSettings,
  type Limits,
} from "src/resources/utils/lost-limits";
import { seconds } from "./duration";
import {
  emailSchema,
  misplacedRule,
  readRule,
  rulesSchema,
  storedRule,
  type AccessRule,
  type ApiRule,
} from "./access-rule";

// What a reusable policy and an application's own policy have in common.
// Cloudflare takes, stores and returns these fields in the same way for both.

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Cloudflare's messages say characters, but it counts bytes.
const maxBytes = (max: number, message: string) =>
  v.check((text: string) => Buffer.byteLength(text) <= max, message);

const approvalGroupSchema = v.pipe(
  v.strictObject({
    /** How many people of the group must approve. */
    approvals_needed: v.pipe(v.number(), v.integer(), v.minValue(1)),
    /** The email addresses of the approvers. */
    email_addresses: v.exactOptional(
      v.pipe(
        v.array(emailSchema),
        // Cloudflare drops an empty list when the group has a Gateway list, and
        // refuses the group otherwise.
        v.minLength(1, "Leave the list out instead of leaving it empty."),
      ),
    ),
    /** The ID of a Gateway list that has the approvers' email addresses. */
    email_list_uuid: v.exactOptional(
      v.pipe(v.string(), v.regex(UUID, "It must be the UUID of a list.")),
    ),
  }),
  v.check(
    (group) =>
      (group.email_addresses === undefined) !==
      (group.email_list_uuid === undefined),
    "An approval group needs either email_addresses or email_list_uuid.",
  ),
  v.check(
    (group) =>
      !group.email_addresses ||
      group.approvals_needed <= group.email_addresses.length,
    "An approval group can't need more approvals than it has email_addresses.",
  ),
);

type ApprovalGroup = v.InferOutput<typeof approvalGroupSchema>;

const clipboardFormatsSchema = v.pipe(
  v.array(v.picklist(["text", "file"])),
  // Cloudflare drops an empty list.
  v.minLength(1, "Leave the list out instead of leaving it empty."),
);

const connectionRulesSchema = v.strictObject({
  /** Rules for SSH, for a policy of an infrastructure application. */
  ssh: v.exactOptional(
    v.pipe(
      v.strictObject({
        /** The Unix users that the visitor can log in as. */
        usernames: v.exactOptional(
          v.pipe(
            v.array(v.pipe(v.string(), v.nonEmpty())),
            v.minLength(1, "Give at least one Unix user."),
          ),
        ),
        /**
         * Whether the visitor can also log in as the name before the `@` of
         * their email address.
         */
        allow_email_alias: v.exactOptional(v.boolean()),
        /**
         * What the visitor can do. A member that is left out is `false`.
         * Without `capabilities`, Access allows a shell, commands and SFTP.
         */
        capabilities: v.exactOptional(
          v.pipe(
            v.strictObject({
              shell: v.exactOptional(v.boolean()),
              exec: v.exactOptional(v.boolean()),
              sftp: v.exactOptional(v.boolean()),
              local_port_forwarding: v.exactOptional(v.boolean()),
            }),
            v.check(
              (capabilities) => Object.values(capabilities).includes(true),
              "SSH capabilities must allow at least one of shell, exec, sftp and local_port_forwarding.",
            ),
          ),
        ),
      }),
      v.check(
        (ssh) => ssh.usernames !== undefined || ssh.allow_email_alias === true,
        "SSH rules need usernames, or allow_email_alias: true.",
      ),
    ),
  ),
  /** Rules for the clipboard over RDP. */
  rdp: v.exactOptional(
    v.strictObject({
      /** What the visitor can paste into the target: `text` and `file`. */
      allowed_clipboard_local_to_remote_formats: v.exactOptional(
        clipboardFormatsSchema,
      ),
      /** What the visitor can copy from the target: `text` and `file`. */
      allowed_clipboard_remote_to_local_formats: v.exactOptional(
        clipboardFormatsSchema,
      ),
    }),
  ),
});

type ConnectionRules = v.InferOutput<typeof connectionRulesSchema>;

export type PolicyParams = {
  PolicyName: string;
  Decision: PolicyDecision;
  Include: AccessRule[];
  Exclude?: AccessRule[];
  Require?: AccessRule[];
  SessionDuration?: string;
  PurposeJustificationRequired?: boolean;
  PurposeJustificationPrompt?: string;
  ApprovalRequired?: boolean;
  ApprovalGroups?: ApprovalGroup[];
  ConnectionRules?: ConnectionRules;
};

// Each optional param has a `default`, so that deploy notices when someone
// sets the field outside notation, and clears it. `limits` has the exceptions.
export const policyFields = {
  /**
   * The name that the dashboard shows, at most 150 bytes in UTF-8. Two
   * policies can have the same name.
   */
  PolicyName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.check((name) => name.trim() !== "", "PolicyName can't be empty."),
      maxBytes(150, "PolicyName can be at most 150 bytes in UTF-8."),
    ),
  },
  /**
   * What Access does with a visitor that matches the policy. `allow` lets the
   * visitor in after a login, and `deny` keeps the visitor out.
   * `non_identity` lets in a request with a credential that needs no login,
   * such as a service token. `bypass` turns Access off for the request. The
   * dashboard calls them Allow, Block, Service Auth and Bypass.
   */
  Decision: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.decision),
  },
  /** The rules of which a visitor must match at least one. */
  Include: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      rulesSchema,
      v.minLength(
        1,
        "Include needs at least one rule. For every visitor, use { everyone: {} }.",
      ),
    ),
  },
  /** The rules of which a visitor must match none. */
  Exclude: {
    propertyType: "param",
    presence: "optional",
    default: [] as AccessRule[],
    value: rulesSchema,
  },
  /** The rules of which a visitor must match all. */
  Require: {
    propertyType: "param",
    presence: "optional",
    default: [] as AccessRule[],
    value: rulesSchema,
  },
  /**
   * How long a visitor's session lasts, such as `30m` or `2h45m`. It replaces
   * the session duration of the application.
   */
  SessionDuration: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(\d+(\.\d+)?(ns|us|ms|s|m|h))*$/,
        "SessionDuration must be a duration with the units ns, us, ms, s, m and h, such as 30m or 2h45m.",
      ),
    ),
  },
  /** Whether a visitor must write a reason when they log in. */
  PurposeJustificationRequired: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** The text above the field for the reason, at most 500 bytes in UTF-8. */
  PurposeJustificationPrompt: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.pipe(
      v.string(),
      maxBytes(
        500,
        "PurposeJustificationPrompt can be at most 500 bytes in UTF-8.",
      ),
    ),
  },
  /** Whether an approver must let the visitor in for each session. */
  ApprovalRequired: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /** Who can approve. */
  ApprovalGroups: {
    propertyType: "param",
    presence: "optional",
    default: [] as ApprovalGroup[],
    value: v.array(approvalGroupSchema),
  },
  /** What a visitor can do on a target of the application over SSH and RDP. */
  ConnectionRules: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: connectionRulesSchema,
  },
} as const;

/** Returns the rules with every member that a read returns. */
function storedConnectionRules({ ssh, rdp }: ConnectionRules): ConnectionRules {
  return {
    ...(ssh && {
      ssh: {
        ...ssh,
        allow_email_alias: ssh.allow_email_alias ?? false,
        ...(ssh.capabilities && {
          capabilities: {
            shell: false,
            exec: false,
            sftp: false,
            local_port_forwarding: false,
            ...ssh.capabilities,
          },
        }),
      },
    }),
    ...(rdp && { rdp }),
  };
}

/**
 * Checks the params together. Returns the ones that Cloudflare rewrites, in the
 * form that a read returns.
 */
export function storedParams(
  config: Partial<PolicyParams>,
): Partial<PolicyParams> {
  const isKnown = (...params: (keyof PolicyParams)[]) =>
    !params.some((param) => isPending(config, param));
  const fail = (reason: string): never => {
    const policy = isKnown("PolicyName")
      ? `The Access policy ${config.PolicyName}`
      : "An Access policy";
    throw new Error(`${policy} ${reason}.`);
  };

  if (
    isKnown("Decision", "PurposeJustificationRequired") &&
    config.PurposeJustificationRequired &&
    config.Decision !== "allow"
  ) {
    return fail(
      `has the decision ${config.Decision}. Only an allow policy can have PurposeJustificationRequired`,
    );
  }
  if (
    isKnown("ApprovalRequired", "PurposeJustificationRequired") &&
    config.ApprovalRequired &&
    !config.PurposeJustificationRequired
  ) {
    return fail(
      "has ApprovalRequired, which also needs PurposeJustificationRequired: true",
    );
  }
  // Cloudflare stores such groups without an error, so the user wouldn't learn
  // that the policy doesn't require an approval.
  if (
    isKnown("ApprovalRequired", "ApprovalGroups") &&
    config.ApprovalGroups?.length &&
    !config.ApprovalRequired
  ) {
    return fail("has ApprovalGroups, which also need ApprovalRequired: true");
  }

  // The schema reports invalid rules and an unknown decision.
  const decision =
    isKnown("Decision") && v.is(v.picklist(values.decision), config.Decision)
      ? config.Decision
      : undefined;
  const stored: Partial<PolicyParams> = {};
  for (const param of ["Include", "Exclude", "Require"] as const) {
    const reason = decision && misplacedRule(decision, config, param);
    if (reason) return fail(reason);
    if (isKnown(param) && v.is(rulesSchema, config[param])) {
      stored[param] = config[param].map(storedRule);
    }
  }
  if (
    isKnown("ConnectionRules") &&
    v.is(connectionRulesSchema, config.ConnectionRules)
  ) {
    stored.ConnectionRules = storedConnectionRules(config.ConnectionRules);
  }
  return stored;
}

// A PUT removes what the request leaves out, so this is also the request of an
// update.
export const policyRequest = (
  params: PolicyParams,
): Omit<CreatePolicyInput, "account_id"> => ({
  name: params.PolicyName,
  decision: params.Decision,
  include: params.Include as ApiRule[],
  exclude: params.Exclude as ApiRule[] | undefined,
  require: params.Require as ApiRule[] | undefined,
  session_duration: params.SessionDuration || undefined,
  purpose_justification_required: params.PurposeJustificationRequired,
  purpose_justification_prompt: params.PurposeJustificationPrompt || undefined,
  approval_required: params.ApprovalRequired,
  approval_groups: params.ApprovalGroups,
  // Cloudflare would store an empty object.
  connection_rules:
    params.ConnectionRules && Object.keys(params.ConnectionRules).length > 0
      ? params.ConnectionRules
      : undefined,
});

// Cloudflare leaves out a field that isn't set, so this returns its default.
// Drift compares only fields that the read returns.
export const readParams = (policy: GetPolicyOutput) => ({
  PolicyName: policy.name ?? "",
  Decision: policy.decision,
  Include: policy.include.map(readRule),
  Exclude: (policy.exclude ?? []).map(readRule),
  Require: (policy.require ?? []).map(readRule),
  SessionDuration: policy.session_duration ?? "",
  PurposeJustificationRequired: policy.purpose_justification_required ?? false,
  PurposeJustificationPrompt: policy.purpose_justification_prompt ?? "",
  ApprovalRequired: policy.approval_required ?? false,
  ApprovalGroups: (policy.approval_groups ?? []) as ApprovalGroup[],
  ConnectionRules: readConnectionRules(policy.connection_rules),
});

const limits: Limits<PolicyParams> = {
  names: [
    "Exclude",
    "Require",
    "SessionDuration",
    "PurposeJustificationRequired",
    "PurposeJustificationPrompt",
    "ApprovalRequired",
    "ApprovalGroups",
    "ConnectionRules",
  ],
  lists: ["Exclude", "Require", "ApprovalGroups"],
  kindOf: (path, value) => {
    // It replaces the session of the application, which isn't known here. The
    // default of an application is 24 hours.
    if (path === "SessionDuration") {
      return seconds(value) <= seconds("24h") ? "limit" : "unclear";
    }
    // Without capabilities, Access allows all of them but port forwarding.
    if (path === "ConnectionRules.ssh.capabilities") {
      const { shell, exec, sftp, local_port_forwarding } = value as Record<
        string,
        boolean | undefined
      >;
      if (!local_port_forwarding) return "limit";
      return shell && exec && sftp ? "looser" : "unclear";
    }
    const isUnclear =
      path === "ConnectionRules.ssh.allow_email_alias" ||
      path.startsWith("ConnectionRules.rdp");
    return isUnclear ? "unclear" : "limit";
  },
};

/** Returns the params of a policy, without the limits that `params` don't have. */
export function readOwnParams(policy: GetPolicyOutput, params?: PolicyParams) {
  const own = ownSettings(readParams(policy), params, limits);
  // Each of these has a default, which plan compares with the read.
  return {
    ...own,
    SessionDuration: own.SessionDuration ?? "",
    PurposeJustificationRequired: own.PurposeJustificationRequired ?? false,
    PurposeJustificationPrompt: own.PurposeJustificationPrompt ?? "",
    ApprovalRequired: own.ApprovalRequired ?? false,
    ConnectionRules: own.ConnectionRules ?? {},
  };
}

/**
 * Throws if an update would remove a rule or a limit that the code never had,
 * such as a rule to exclude that someone else has added. Returns whether the
 * update has nothing to do. `found` has the other params that a read returns.
 */
export function refuseLostRules(
  policy: GetPolicyOutput,
  change: { patch: object; params: PolicyParams; state: object },
  found: object,
): boolean {
  return refuseLostSettings(
    `The Access policy ${policy.name}`,
    lostSettings(readParams(policy), change, limits),
    (params) => ({ ...found, ...readOwnParams(policy, params) }),
    change,
  );
}

/**
 * Returns the members of a policy that notation doesn't manage, as the request
 * of an update takes them.
 */
export function unmanagedMembers(
  policy: GetPolicyOutput,
): Pick<
  CreatePolicyInput,
  "isolation_required" | "mfa_config" | "policy_resolution_account_id"
> {
  // Cloudflare's API model says that a read returns them. The type of the
  // output leaves them out, because the blueprint has no test that sets them.
  // Each one needs a feature that its test account lacks.
  const { isolation_required, mfa_config, policy_resolution_account_id } =
    policy as Partial<CreatePolicyInput>;
  return { isolation_required, mfa_config, policy_resolution_account_id };
}

function readConnectionRules(
  rules: GetPolicyOutput["connection_rules"],
): ConnectionRules {
  if (!rules?.ssh) return (rules ?? {}) as ConnectionRules;
  // `usernames` is `null` when only `allow_email_alias` is set.
  const { usernames, ...ssh } = rules.ssh;
  return {
    ...rules,
    ssh: { ...ssh, ...(usernames && { usernames }) },
  } as ConnectionRules;
}

/**
 * Returns an error that says which rule Cloudflare refused, when its answer
 * says so. Its message is only `invalid 'include' configuration`, and the
 * reason is in `error_chain`.
 */
export function invalidRuleError(
  error: unknown,
  known: ErrorEntry | undefined,
): Error | undefined {
  if (known?.kind !== "invalid input" || !(error instanceof CloudflareError)) {
    return undefined;
  }
  const reasons = errorsOf(error.body).flatMap((item) => {
    const { error_chain: chain } = item as { error_chain?: unknown };
    return errorsOf({ errors: chain }).map(({ message }) => message);
  });
  if (reasons.length === 0) return undefined;
  return new Error(`${error.message} (${reasons.join(": ")})`, {
    cause: error,
  });
}
