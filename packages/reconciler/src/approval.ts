import { createHash } from "node:crypto";
import { durableValueCodec } from "@notation/durable/runtime";
import { hasTag, type BaseResource, type Schema } from "@notation/resource";
import type { RetiredInstance, StateNode, StateBackend } from "@notation/state";
import {
  checkAwsStage,
  type AwsSelection,
  type SavedTargetBackend,
} from "./aws-target";
import { destruction } from "./destroy-plan";
import type { DurableWorkflowOptions } from "./durable/types";
import { instanceHash } from "./overrides";
import { copyLoss, type Plan } from "./plan";
import { planRecords, type CreatePlanOptions } from "./planner";
import {
  resolveRecordClass,
  workflowRegistry,
  type ResourceRegistry,
} from "./resource-registry";
import { recordHider } from "./sensitive";

export type Approval = { code: string; digest: string };
export type RunApproval = Approval | "all";
export type ApprovalAccount = {
  name: string;
  account: string;
  region?: string;
};
type Workflow = "deploy" | "destroy";

export class ApprovalRequiredError extends Error {
  readonly _tag = "ApprovalRequiredError";
  readonly changed = false;
  constructor(
    stale: boolean,
    message = stale
      ? "The approved list of deletes has changed. Review it again."
      : "This run would delete data. Review and approve the losses first.",
  ) {
    super(message);
    this.name = this._tag;
  }
  static is(error: unknown): error is ApprovalRequiredError {
    return hasTag(error, "ApprovalRequiredError");
  }
}

export class UnapprovedLoss extends Error {
  constructor(
    readonly deletes: string,
    readonly replace: string,
    id: string,
  ) {
    super(
      `Deleting ${id} would lose ${deletes}. Review --replace ${replace} to approve it.`,
    );
    this.name = "UnapprovedLoss";
  }
}

function hash(value: unknown): string {
  const encoded = durableValueCodec.encode(value);
  if (encoded.status === "invalid") throw new Error(encoded.message);
  return createHash("sha256").update(encoded.canonical).digest("hex");
}

// A read can fill in outputs under the hold. The key, saved params and
// operation time still identify that copy. Retired copies have their own time.
function copyHash(
  node: StateNode,
  schema: Schema,
  deletes: string | false,
  retired?: RetiredInstance,
) {
  const copy = retired ?? node;
  const keys = Object.entries(schema).flatMap(([name, item]) =>
    "primaryKey" in item && item.primaryKey ? [name] : [],
  );
  const key = keys.length
    ? Object.fromEntries(keys.map((name) => [name, copy.output[name]]))
    : copy.output;
  return hash([
    node.id,
    node.type,
    node.provider,
    key,
    copy.params,
    deletes,
    retired
      ? ["retired", retired.retiredAt]
      : [node.lastOperation, node.lastOperationAt],
  ]);
}

/** False when no class that the run knows can lose data. */
export function mayLoseData(opts: {
  resources: BaseResource[];
  registry?: ResourceRegistry;
}): boolean {
  return [...workflowRegistry(opts).values()].some(
    (Resource) => Resource.deletes !== false,
  );
}

export type ReviewSnapshot = {
  records: StateNode[];
  instances?: Map<string, string>;
};

export function reviewedCopies(
  workflow: Workflow,
  deploymentId: string,
  accounts: ApprovalAccount[] | undefined,
  plan: Plan,
  { records, instances }: ReviewSnapshot,
  registry: ResourceRegistry,
) {
  const byId = new Map(records.map((node) => [node.id, node]));
  const copies: string[] = [];
  const list: string[] = [];
  let hasLoss = false;
  for (const node of plan.nodes) {
    if (
      node.deletes === undefined ||
      (workflow === "deploy" && node.deletes === false)
    ) {
      continue;
    }
    if (node.deletes !== false) hasLoss = true;
    const record = byId.get(node.id);
    if (!record) {
      // Plan can predict a second replace of a resource yet to be created.
      // No existing copy can be authorised by that prediction.
      list.push(hash(["new", node.id, node.type, node.deletes]));
      continue;
    }
    const retired =
      node.retiredIndex === undefined
        ? undefined
        : record.retired![node.retiredIndex]!;
    const Resource = resolveRecordClass(registry, record);
    const copy = copyHash(
      record,
      Resource?.schema ?? {},
      node.deletes,
      retired,
    );
    copies.push(copy);
    list.push(
      hash([
        copy,
        instances?.get(record.id),
        retired ? undefined : record.version,
        (retired ?? record).output,
      ]),
    );
  }
  const scope = (accounts ?? [])
    .map(({ name, account, region }) => hash([name, account, region]))
    .sort();
  const digest = hash([workflow, deploymentId, scope, list.sort()]);
  return { approval: { digest, code: digest.slice(0, 8) }, copies, hasLoss };
}

type ReviewOptions = Omit<CreatePlanOptions, "driftDetection"> & {
  deploymentId: string;
  state: StateBackend &
    SavedTargetBackend & { reviewSnapshot?(): Promise<ReviewSnapshot> };
  accounts?: ApprovalAccount[];
  /** What the check of the AWS target returned, if the caller has made it. */
  selection?: AwsSelection;
};

export async function reviewChanges(workflow: Workflow, opts: ReviewOptions) {
  const saved = opts.state.reviewSnapshot
    ? await opts.state.reviewSnapshot()
    : { records: await opts.state.values() };
  // Deploy and destroy compare the approval with records that hide them too.
  const records = saved.records.map(recordHider(opts));
  const snapshot = { ...saved, records };
  const { keep } =
    opts.selection ?? (await checkAwsStage({ ...opts, records }, workflow));
  const registry = workflowRegistry(opts);
  const outputs = opts.resources.map((resource) => resource.output);
  try {
    const plan =
      workflow === "destroy"
        ? destruction(opts, records, keep).plan
        : await planRecords({ ...opts, driftDetection: false }, records);
    return {
      plan,
      ...reviewedCopies(
        workflow,
        opts.deploymentId,
        opts.accounts,
        plan,
        snapshot,
        registry,
      ),
    };
  } finally {
    opts.resources.forEach((resource, index) =>
      resource.setOutput(outputs[index]!),
    );
  }
}

export function checkApproval(
  opts: DurableWorkflowOptions,
  review: ReturnType<typeof reviewedCopies>,
) {
  const { approval } = opts;
  if (opts.dryRun || approval === "all") return [];
  if (approval === undefined) {
    if (review.hasLoss) throw new ApprovalRequiredError(false);
    return [];
  }
  if (
    approval.digest !== review.approval.digest ||
    approval.code !== review.approval.code
  ) {
    throw new ApprovalRequiredError(true);
  }
  return review.copies;
}

// Several replacements can share a blocker. Each checks the original list,
// but only the first delete can use the approval of that copy.
export class ApprovedCopies {
  private readonly remaining = new Map<string, number>();
  constructor(copies: string[]) {
    for (const copy of copies) this.add(copy);
  }
  add(copy: string) {
    this.remaining.set(copy, (this.remaining.get(copy) ?? 0) + 1);
  }
  allows(copy: string, consume: boolean) {
    const count = this.remaining.get(copy);
    if (count === undefined) return false;
    if (!consume) return true;
    if (count === 0) return false;
    this.remaining.set(copy, count - 1);
    return true;
  }
}

export async function assertApproved(
  opts: DurableWorkflowOptions,
  node: StateNode,
  {
    retired,
    target = node,
    workflow = "deploy",
    consume = false,
  }: {
    retired?: RetiredInstance;
    target?: StateNode;
    workflow?: Workflow;
    consume?: boolean;
  } = {},
): Promise<void> {
  if (opts.dryRun || opts.approval === "all") return;
  const registry = workflowRegistry(opts);
  const Resource = resolveRecordClass(registry, node);
  const deletes = copyLoss(Resource, node, retired);
  if (opts.oldRun) {
    // A replay also gets here for a copy that the old version has deleted.
    if (deletes === false || !(await opts.oldRun.lists(node, retired))) return;
    target = await opts.oldRun.renamed(target);
  }
  if (deletes === false && !(opts.approval && workflow === "destroy")) return;
  const copy = copyHash(node, Resource?.schema ?? {}, deletes, retired);
  if (opts.approvedCopies?.allows(copy, consume)) return;
  if (deletes === false) {
    throw new Error(`Delete of ${node.id} was not approved.`);
  }
  const schema = resolveRecordClass(registry, target)?.schema ?? {};
  throw new UnapprovedLoss(
    deletes,
    `${target.id}@${instanceHash(opts.state.deploymentId, { schema }, target)}`,
    node.id,
  );
}

// A create-first replace moves the approved copy into the retired list.
// Only that exact entry can spend the approval during cleanup.
export async function approveRetirement(
  opts: DurableWorkflowOptions,
  node: StateNode,
  retired: RetiredInstance,
): Promise<void> {
  if (opts.dryRun || opts.approval === "all") return;
  await assertApproved(opts, node, { consume: true });
  const Resource = resolveRecordClass(workflowRegistry(opts), node);
  const deletes = copyLoss(Resource, node, retired);
  if (deletes !== false) {
    opts.approvedCopies?.add(
      copyHash(node, Resource?.schema ?? {}, deletes, retired),
    );
  }
}
