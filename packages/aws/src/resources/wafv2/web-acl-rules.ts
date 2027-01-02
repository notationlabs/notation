import * as v from "valibot";
import type {
  CreateWebACLInput,
  GetWebACLOutput,
} from "@notation/blueprints-aws-wafv2";
import { isPlainObject } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";

// The rules of a web ACL as config gives them, and their translation to and
// from AWS WAF's form. The schemas are strict, because a misspelled member
// would weaken a rule without an error. A member whose default the blueprint
// doesn't give is required where AWS WAF might fill it in.

const values = (
  await optionalPackage(
    "wafv2",
    () => import("@notation/blueprints-aws-wafv2/web-acl"),
  )
).values;

/** What a read returns in place of a text that can be a secret. */
const HIDDEN = "[undeclared]";

const text = (max: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(max));
const wholeNumber = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const name = v.pipe(
  v.string(),
  v.regex(
    /^[\w-]{1,128}$/,
    "Expected 1 to 128 letters, digits, hyphens and underscores",
  ),
);
const arn = v.pipe(v.string(), v.minLength(20), v.maxLength(2_048));
const nothing = v.strictObject({});
const oneOrMore = <T extends v.GenericSchema>(entry: T) =>
  v.pipe(v.array(entry), v.minLength(1));
/** AWS WAF takes one member of such an object, and leaves out the others. */
const exactlyOne = <T extends v.GenericSchema<object>>(
  what: string,
  schema: T,
) =>
  v.pipe(
    schema,
    v.check(
      (value) =>
        Object.values(value).filter((member) => member !== undefined).length ===
        1,
      `Expected exactly one ${what}`,
    ),
  );

const match =
  values[
    "Rules[].Statement.ByteMatchStatement.FieldToMatch.UriFragment.FallbackBehavior"
  ];
const oversize =
  values[
    "Rules[].Statement.ByteMatchStatement.FieldToMatch.Body.OversizeHandling"
  ];
const scope =
  values[
    "Rules[].Statement.ByteMatchStatement.FieldToMatch.Headers.MatchScope"
  ];
const payload =
  values[
    "Rules[].Statement.ManagedRuleGroupStatement.ManagedRuleGroupConfigs[].AWSManagedRulesATPRuleSet.RequestInspection.PayloadType"
  ];

const fieldToMatch = exactlyOne(
  "part of the request",
  v.strictObject({
    SingleHeader: v.optional(v.strictObject({ Name: text(64) })),
    SingleQueryArgument: v.optional(v.strictObject({ Name: text(64) })),
    AllQueryArguments: v.optional(nothing),
    UriPath: v.optional(nothing),
    QueryString: v.optional(nothing),
    Method: v.optional(nothing),
    Body: v.optional(
      v.strictObject({ OversizeHandling: v.picklist(oversize) }),
    ),
    JsonBody: v.optional(
      v.strictObject({
        MatchPattern: exactlyOne(
          "pattern",
          v.strictObject({
            All: v.optional(nothing),
            IncludedPaths: v.optional(oneOrMore(text(512))),
          }),
        ),
        MatchScope: v.picklist(scope),
        InvalidFallbackBehavior: v.optional(
          v.picklist(
            values[
              "Rules[].Statement.ByteMatchStatement.FieldToMatch.JsonBody.InvalidFallbackBehavior"
            ],
          ),
        ),
        OversizeHandling: v.picklist(oversize),
      }),
    ),
    Headers: v.optional(
      v.strictObject({
        MatchPattern: exactlyOne(
          "pattern",
          v.strictObject({
            All: v.optional(nothing),
            IncludedHeaders: v.optional(oneOrMore(text(64))),
            ExcludedHeaders: v.optional(oneOrMore(text(64))),
          }),
        ),
        MatchScope: v.picklist(scope),
        OversizeHandling: v.picklist(oversize),
      }),
    ),
    Cookies: v.optional(
      v.strictObject({
        MatchPattern: exactlyOne(
          "pattern",
          v.strictObject({
            All: v.optional(nothing),
            IncludedCookies: v.optional(oneOrMore(text(60))),
            ExcludedCookies: v.optional(oneOrMore(text(60))),
          }),
        ),
        MatchScope: v.picklist(scope),
        OversizeHandling: v.picklist(oversize),
      }),
    ),
    HeaderOrder: v.optional(
      v.strictObject({ OversizeHandling: v.picklist(oversize) }),
    ),
    JA3Fingerprint: v.optional(
      v.strictObject({ FallbackBehavior: v.picklist(match) }),
    ),
    JA4Fingerprint: v.optional(
      v.strictObject({ FallbackBehavior: v.picklist(match) }),
    ),
    UriFragment: v.optional(
      v.strictObject({ FallbackBehavior: v.picklist(match) }),
    ),
  }),
);

/** Headers that every client sends, so that matching one reveals no secret. */
const publicHeaders = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "connection",
  "content-encoding",
  "content-length",
  "content-type",
  "host",
  "origin",
  "range",
  "referer",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "transfer-encoding",
  "user-agent",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-port",
  "x-forwarded-proto",
  "x-requested-with",
]);

const isPublic = (header: unknown) =>
  typeof header === "string" && publicHeaders.has(header.toLowerCase());

/** Parts that say what a client asks for or how it connects, without a secret. */
const publicParts = new Set([
  "HeaderOrder",
  "JA3Fingerprint",
  "JA4Fingerprint",
  "Method",
  "UriFragment",
  "UriPath",
]);

/**
 * Whether a text that is compared with this part of the request can be a
 * secret, such as a header that only CloudFront knows, or an API key in a query
 * argument or a body. State keeps the rules as plain text. A part that isn't
 * known to be public counts as one that can hold a secret.
 */
function comparesSecret(field: Record<string, unknown>): boolean {
  return Object.entries(field).some(([part, value]) => {
    if (value === undefined || publicParts.has(part)) return false;
    if (!isPlainObject(value)) return true;
    if (part === "SingleHeader") return !isPublic(value.Name);
    if (part !== "Headers") return true;
    const included = isPlainObject(value.MatchPattern)
      ? value.MatchPattern.IncludedHeaders
      : undefined;
    return !(Array.isArray(included) && included.every(isPublic));
  });
}

const noSecret = <T extends v.GenericSchema<{ FieldToMatch: object }>>(
  schema: T,
) =>
  v.pipe(
    schema,
    v.check(
      ({ FieldToMatch }) => !comparesSecret({ ...FieldToMatch }),
      "Expected a part of the request that holds no secret. The text for a custom header, a cookie, the query string or the body can be one, and state would keep it as plain text. Put it in a regex pattern set outside Notation, and use a RegexPatternSetReferenceStatement",
    ),
  );

const textTransformations = v.pipe(
  v.array(
    v.strictObject({
      Priority: wholeNumber(0),
      Type: v.picklist(
        values[
          "Rules[].Statement.ByteMatchStatement.TextTransformations[].Type"
        ],
      ),
    }),
  ),
  v.minLength(1),
);

const inspected = {
  FieldToMatch: fieldToMatch,
  TextTransformations: textTransformations,
  PreParseTextTransformations: v.optional(
    oneOrMore(
      v.strictObject({
        Priority: wholeNumber(0),
        Type: v.picklist(
          values[
            "Rules[].Statement.ByteMatchStatement.PreParseTextTransformations[].Type"
          ],
        ),
      }),
    ),
  ),
};

const forwardedIp = {
  HeaderName: text(255),
  FallbackBehavior: v.picklist(match),
};

const block = v.strictObject({
  CustomResponse: v.optional(
    v.strictObject({
      ResponseCode: wholeNumber(200, 599),
      /** The key of an entry of `CustomResponseBodies`. */
      CustomResponseBodyKey: v.optional(name),
      /** Everyone who gets blocked can read these headers. */
      ResponseHeaders: v.optional(
        oneOrMore(v.strictObject({ Name: text(64), Value: text(255) })),
      ),
    }),
  ),
});

export const defaultActionValue = exactlyOne(
  "action",
  v.strictObject({ Block: v.optional(block), Allow: v.optional(nothing) }),
);

const action = exactlyOne(
  "action",
  v.strictObject({
    Block: v.optional(block),
    Allow: v.optional(nothing),
    Count: v.optional(nothing),
    Captcha: v.optional(nothing),
    Challenge: v.optional(nothing),
  }),
);

const ruleActionOverrides = v.optional(
  v.pipe(
    v.array(v.strictObject({ Name: name, ActionToUse: action })),
    v.minLength(1),
    v.maxLength(100),
  ),
);

const field = v.strictObject({ Identifier: text(512) });
const responseInspection = v.optional(
  exactlyOne(
    "part of the response",
    v.strictObject({
      StatusCode: v.optional(
        v.strictObject({
          SuccessCodes: oneOrMore(wholeNumber(0, 999)),
          FailureCodes: oneOrMore(wholeNumber(0, 999)),
        }),
      ),
      Header: v.optional(
        v.strictObject({
          Name: text(200),
          SuccessValues: oneOrMore(text(100)),
          FailureValues: oneOrMore(text(100)),
        }),
      ),
      BodyContains: v.optional(
        v.strictObject({
          SuccessStrings: oneOrMore(text(100)),
          FailureStrings: oneOrMore(text(100)),
        }),
      ),
      Json: v.optional(
        v.strictObject({
          Identifier: text(512),
          SuccessValues: oneOrMore(text(100)),
          FailureValues: oneOrMore(text(100)),
        }),
      ),
    }),
  ),
);

const managedRuleGroupConfig = exactlyOne(
  "rule set",
  v.strictObject({
    AWSManagedRulesBotControlRuleSet: v.optional(
      v.strictObject({
        InspectionLevel: v.picklist(
          values[
            "Rules[].Statement.ManagedRuleGroupStatement.ManagedRuleGroupConfigs[].AWSManagedRulesBotControlRuleSet.InspectionLevel"
          ],
        ),
        EnableMachineLearning: v.optional(v.boolean()),
      }),
    ),
    AWSManagedRulesATPRuleSet: v.optional(
      v.strictObject({
        LoginPath: text(256),
        /** The names of the fields that hold the login, not their values. */
        RequestInspection: v.optional(
          v.strictObject({
            PayloadType: v.picklist(payload),
            UsernameField: field,
            PasswordField: field,
          }),
        ),
        ResponseInspection: responseInspection,
        EnableRegexInPath: v.optional(v.boolean()),
      }),
    ),
    AWSManagedRulesACFPRuleSet: v.optional(
      v.strictObject({
        CreationPath: text(256),
        RegistrationPagePath: text(256),
        RequestInspection: v.strictObject({
          PayloadType: v.picklist(payload),
          UsernameField: v.optional(field),
          PasswordField: v.optional(field),
          EmailField: v.optional(field),
          PhoneNumberFields: v.optional(oneOrMore(field)),
          AddressFields: v.optional(oneOrMore(field)),
        }),
        ResponseInspection: responseInspection,
        EnableRegexInPath: v.optional(v.boolean()),
      }),
    ),
    AWSManagedRulesAntiDDoSRuleSet: v.optional(
      v.strictObject({
        ClientSideActionConfig: v.strictObject({
          Challenge: v.strictObject({
            UsageOfAction: v.picklist(
              values[
                "Rules[].Statement.ManagedRuleGroupStatement.ManagedRuleGroupConfigs[].AWSManagedRulesAntiDDoSRuleSet.ClientSideActionConfig.Challenge.UsageOfAction"
              ],
            ),
            Sensitivity: v.optional(
              v.picklist(
                values[
                  "Rules[].Statement.ManagedRuleGroupStatement.ManagedRuleGroupConfigs[].AWSManagedRulesAntiDDoSRuleSet.ClientSideActionConfig.Challenge.Sensitivity"
                ],
              ),
            ),
            ExemptUriRegularExpressions: v.optional(
              oneOrMore(v.strictObject({ RegexString: text(512) })),
            ),
          }),
        }),
        SensitivityToBlock: v.optional(
          v.picklist(
            values[
              "Rules[].Statement.ManagedRuleGroupStatement.ManagedRuleGroupConfigs[].AWSManagedRulesAntiDDoSRuleSet.SensitivityToBlock"
            ],
          ),
        ),
      }),
    ),
    AWSManagedRulesAISecurityRuleSet: v.optional(
      v.strictObject({
        BedrockGuardrails: exactlyOne(
          "kind of protection",
          v.strictObject({
            Disable: v.optional(nothing),
            ProtectRequestOnly: v.optional(v.strictObject({ RoleArn: arn })),
            ProtectRequestAndResponse: v.optional(
              v.strictObject({ RoleArn: arn }),
            ),
          }),
        ),
      }),
    ),
  }),
);

const transformed = { TextTransformations: textTransformations };
const customKey = exactlyOne(
  "key",
  v.strictObject({
    Header: v.optional(v.strictObject({ Name: text(64), ...transformed })),
    Cookie: v.optional(v.strictObject({ Name: text(64), ...transformed })),
    QueryArgument: v.optional(
      v.strictObject({ Name: text(64), ...transformed }),
    ),
    QueryString: v.optional(v.strictObject(transformed)),
    UriPath: v.optional(v.strictObject(transformed)),
    HTTPMethod: v.optional(nothing),
    ForwardedIP: v.optional(nothing),
    IP: v.optional(nothing),
    LabelNamespace: v.optional(v.strictObject({ Namespace: text(1_024) })),
    JA3Fingerprint: v.optional(
      v.strictObject({ FallbackBehavior: v.picklist(match) }),
    ),
    JA4Fingerprint: v.optional(
      v.strictObject({ FallbackBehavior: v.picklist(match) }),
    ),
    ASN: v.optional(nothing),
  }),
);

// The statements that hold no other statement.
const simpleStatements = {
  ByteMatchStatement: v.optional(
    noSecret(
      v.strictObject({
        /** The text to look for. Config and state keep it as plain text. */
        SearchString: v.pipe(v.string(), v.minLength(1)),
        PositionalConstraint: v.picklist(
          values["Rules[].Statement.ByteMatchStatement.PositionalConstraint"],
        ),
        ...inspected,
      }),
    ),
  ),
  RegexMatchStatement: v.optional(
    noSecret(v.strictObject({ RegexString: text(512), ...inspected })),
  ),
  RegexPatternSetReferenceStatement: v.optional(
    v.strictObject({ ARN: arn, ...inspected }),
  ),
  SqliMatchStatement: v.optional(
    v.strictObject({
      SensitivityLevel: v.picklist(
        values["Rules[].Statement.SqliMatchStatement.SensitivityLevel"],
      ),
      ...inspected,
    }),
  ),
  XssMatchStatement: v.optional(v.strictObject(inspected)),
  SizeConstraintStatement: v.optional(
    v.strictObject({
      ComparisonOperator: v.picklist(
        values["Rules[].Statement.SizeConstraintStatement.ComparisonOperator"],
      ),
      Size: wholeNumber(0, 21_474_836_480),
      ...inspected,
    }),
  ),
  GeoMatchStatement: v.optional(
    v.strictObject({
      CountryCodes: oneOrMore(
        v.picklist(values["Rules[].Statement.GeoMatchStatement.CountryCodes"]),
      ),
      ForwardedIPConfig: v.optional(v.strictObject(forwardedIp)),
    }),
  ),
  AsnMatchStatement: v.optional(
    v.strictObject({
      AsnList: v.pipe(
        v.array(wholeNumber(0, 4_294_967_295)),
        v.minLength(1),
        v.maxLength(100),
      ),
      ForwardedIPConfig: v.optional(v.strictObject(forwardedIp)),
    }),
  ),
  IPSetReferenceStatement: v.optional(
    v.strictObject({
      ARN: arn,
      IPSetForwardedIPConfig: v.optional(
        v.strictObject({
          ...forwardedIp,
          Position: v.picklist(
            values[
              "Rules[].Statement.IPSetReferenceStatement.IPSetForwardedIPConfig.Position"
            ],
          ),
        }),
      ),
    }),
  ),
  LabelMatchStatement: v.optional(
    v.strictObject({
      Scope: v.picklist(values["Rules[].Statement.LabelMatchStatement.Scope"]),
      Key: text(1_024),
    }),
  ),
  RuleGroupReferenceStatement: v.optional(
    v.strictObject({ ARN: arn, RuleActionOverrides: ruleActionOverrides }),
  ),
};

const rateBased = {
  Limit: wholeNumber(10, 2_000_000_000),
  /** How many seconds AWS WAF counts the requests for. */
  EvaluationWindowSec: wholeNumber(1),
  AggregateKeyType: v.picklist(
    values["Rules[].Statement.RateBasedStatement.AggregateKeyType"],
  ),
  ForwardedIPConfig: v.optional(v.strictObject(forwardedIp)),
  CustomKeys: v.optional(
    v.pipe(v.array(customKey), v.minLength(1), v.maxLength(5)),
  ),
};

const managedRuleGroup = {
  VendorName: text(128),
  Name: name,
  /** Without it, AWS WAF uses the default version of the group. */
  Version: v.optional(text(64)),
  ManagedRuleGroupConfigs: v.optional(oneOrMore(managedRuleGroupConfig)),
  RuleActionOverrides: ruleActionOverrides,
};

type Members<T extends v.ObjectEntries> = v.InferOutput<
  v.StrictObjectSchema<T, undefined>
>;

/** What a rule looks for. It has exactly one member. */
export interface Statement extends Members<typeof simpleStatements> {
  RateBasedStatement?: RateBasedStatement;
  ManagedRuleGroupStatement?: ManagedRuleGroupStatement;
  AndStatement?: { Statements: Statement[] };
  OrStatement?: { Statements: Statement[] };
  NotStatement?: { Statement: Statement };
}
export interface RateBasedStatement extends Members<typeof rateBased> {
  /** Counts only the requests that match. */
  ScopeDownStatement?: Statement;
}
export interface ManagedRuleGroupStatement extends Members<
  typeof managedRuleGroup
> {
  /** Applies the group only to the requests that match. */
  ScopeDownStatement?: Statement;
}

const statement: v.GenericSchema<Statement> = v.lazy(() => anyStatement);
const statements = v.pipe(v.array(statement), v.minLength(2));
const anyStatement: v.GenericSchema<Statement> = exactlyOne(
  "kind of statement",
  v.strictObject({
    ...simpleStatements,
    RateBasedStatement: v.optional(
      v.strictObject({
        ...rateBased,
        ScopeDownStatement: v.optional(statement),
      }),
    ),
    ManagedRuleGroupStatement: v.optional(
      v.strictObject({
        ...managedRuleGroup,
        ScopeDownStatement: v.optional(statement),
      }),
    ),
    AndStatement: v.optional(v.strictObject({ Statements: statements })),
    OrStatement: v.optional(v.strictObject({ Statements: statements })),
    NotStatement: v.optional(v.strictObject({ Statement: statement })),
  }),
);

export const visibilityConfigValue = v.strictObject({
  SampledRequestsEnabled: v.boolean(),
  CloudWatchMetricsEnabled: v.boolean(),
  MetricName: v.pipe(
    v.string(),
    v.regex(
      /^[\w#:.\-/]{1,255}$/,
      "Expected 1 to 255 letters, digits and _ # : . - /",
    ),
  ),
});

export const immunityValue = v.strictObject({
  ImmunityTimeProperty: v.strictObject({
    /** How many seconds a solved puzzle counts for. */
    ImmunityTime: wholeNumber(60, 259_200),
  }),
});

const usesRuleGroup = (value: Statement) =>
  value.ManagedRuleGroupStatement !== undefined ||
  value.RuleGroupReferenceStatement !== undefined;

const rule = v.pipe(
  v.strictObject({
    Name: name,
    /** AWS WAF starts with the lowest one. */
    Priority: wholeNumber(0),
    Statement: statement,
    /** What to do with a request that matches. Not for a rule group. */
    Action: v.optional(action),
    /** For a rule group. `None` keeps the actions of its rules. */
    OverrideAction: v.optional(
      exactlyOne(
        "action",
        v.strictObject({
          Count: v.optional(nothing),
          None: v.optional(nothing),
        }),
      ),
    ),
    RuleLabels: v.optional(oneOrMore(v.strictObject({ Name: text(1_024) }))),
    VisibilityConfig: visibilityConfigValue,
    CaptchaConfig: v.optional(immunityValue),
    ChallengeConfig: v.optional(immunityValue),
  }),
  v.check(
    ({ Statement, Action, OverrideAction }) =>
      usesRuleGroup(Statement)
        ? OverrideAction !== undefined && Action === undefined
        : Action !== undefined && OverrideAction === undefined,
    "Expected OverrideAction for a rule group, and Action for any other statement",
  ),
);
export type Rule = v.InferOutput<typeof rule>;

const different = (member: "Name" | "Priority") =>
  v.check(
    (rules: Rule[]) =>
      new Set(rules.map((entry) => entry[member])).size === rules.length,
    `Expected a different ${member} for each rule`,
  );
export const rulesValue = v.pipe(
  v.array(rule),
  different("Name"),
  different("Priority"),
);

/** Returns the rules in AWS WAF's form, which takes a text to find as bytes. */
export const toWafRules = (rules: Rule[] | undefined) =>
  mapMembers(rules ?? [], (key, value) =>
    key === "SearchString" && typeof value === "string"
      ? Buffer.from(value, "utf8")
      : undefined,
  ) as NonNullable<CreateWebACLInput["Rules"]>;

/**
 * Returns live rules or a live default action in the form of config. Someone
 * can have put a secret in them outside Notation, so a read never returns the
 * value of a header that AWS WAF adds to requests, or a text that config can't
 * hold.
 */
export const fromWaf = (
  live:
    | GetWebACLOutput["WebACL"]["Rules"]
    | GetWebACLOutput["WebACL"]["DefaultAction"],
): unknown =>
  mapMembers(live ?? [], (key, value, parent) => {
    if (key === "InsertHeaders") return HIDDEN;
    if (key !== "SearchString" && key !== "RegexString") return undefined;
    // A regular expression for exempt paths has no FieldToMatch.
    if (
      isPlainObject(parent.FieldToMatch) &&
      comparesSecret(parent.FieldToMatch)
    ) {
      return HIDDEN;
    }
    return value instanceof Uint8Array
      ? Buffer.from(value).toString("utf8")
      : undefined;
  });

/**
 * Copies a value. `change` can return another value for a member, at any depth.
 */
function mapMembers(
  value: unknown,
  change: (
    key: string,
    value: unknown,
    parent: Record<string, unknown>,
  ) => unknown,
): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => mapMembers(entry, change));
  }
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [
      key,
      change(key, member, value) ?? mapMembers(member, change),
    ]),
  );
}
