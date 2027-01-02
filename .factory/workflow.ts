import { type StepRunner, workflow } from "@notation/durable";
import { type CommandResult, edit, lock, review, type Review, run } from "@notation/factory/steps";
import * as github from "@notation/factory-github/steps";

// Takes an issue to a merged pull request. Several jobs build, test and review at the same time, and merge in turn.

const builder = { id: "resource-builder" };
// Cheaper builders. An issue asks for one with a line such as `Builder: sonnet`. Only the first build uses it, so that a
// change that it got wrong goes to the usual builder.
const builders: Record<string, typeof builder> = {
  sonnet: { id: "resource-builder-sonnet" },
  medium: { id: "resource-builder-medium" },
};
const reviewer = { id: "resource-reviewer" };
// For reviews and live tests, which don't compile Blood.
const small = { id: "review" };

const MAX_BUILDS = 12;
const MAX_REPAIRS = 3;
const MAX_UPDATES = 10;
// CI is off, as .github/workflows/pr.test.yaml explains. With CI on, these are "integration-tests" and "blood-tests (engine)".
const CHECKS: string[] = [];
// After the default branch moved. The hub refuses to merge an updated pull request without them.
const MERGE_CHECKS = ["merge-check"];
// The agents don't get a Cloudflare token. The hub's proxy adds it to their calls, as cloudflare-proxy.mjs explains. For
// AWS, they get credentials that last an hour, through aws-config.
export const secrets = ["CLOUDFLARE_ACCOUNT_ID", "NOTATION_E2E_CLOUDFLARE_ZONE_ID"];

const BLUEPRINTS = "notationlabs/blueprints";
const NOTES =
  "Report missing or disputed facts by blueprint ID, version and call. Give the unanswered question, the safe choice and what depends on it. Include existing evidence if available. Do not run proofs except to resolve a risk of deleting user data.";
const KEEP_NOTES = "The context has the notes of the earlier builds of this change as `notes`. Your notes replace them, so repeat the ones that are still right.";
const CONFLICT = "Only the default branch moved, and it conflicts with this change. Merge it, and change nothing else.";

type Issue = { number: number; title: string; body: string | null };
type Work = { pull: github.PullRequest; notes?: string };
type Verdicts = { checks?: github.CheckResults; live?: CommandResult; opinion: Review };

export default workflow<{ repo: string; issue: Issue }, string>(async function* (step, { params: { issue } }) {
  let work: Work | undefined;
  let findings: string | undefined;
  let reviewed: string | undefined;

  for (let round = 0; round <= MAX_REPAIRS; round++) {
    const built: Work = yield* lock(step, `build:${round}`, { name: "build", limit: MAX_BUILDS }, () => build(step, `${round}`, work, findings, round === 0 ? requested(issue) : builder));
    const { pull } = built;
    work = built;
    // The reviewer has already read the rest of the change.
    const context = reviewed ? { task: `You reviewed commit ${reviewed} of this change before. Since then, the builder repaired it, and may have merged the default branch. Only check that the repair fixes these findings and breaks nothing else:\n\n${findings}` } : undefined;

    const [live, opinion] = yield* step.all(`verify:${round}`, [
      step.call(`live:${round}`, run('node "$FACTORY_BASE_DIR/.factory/e2e.mjs"', { name: "live tests", at: pull, secrets, container: small })),
      step.call(`review:${round}`, review(reviewer, { at: pull, secrets, container: small, context })),
    ]);
    const checks = CHECKS.length ? yield* step.call(`checks:${round}`, github.checks(pull, CHECKS)) : undefined;
    reviewed = pull.head;
    yield* report(step, `report:${round}`, pull, { checks, live, opinion });
    findings = problems({ checks, live, opinion });
    if (findings) continue;

    const landed = yield* lock(step, `merge:${round}`, { name: "merge" }, () => land(step, `${round}`, built, { checks, live, opinion }));
    work = landed;
    findings = landed.findings;
    if (findings) continue;

    const merged = `It merged #${landed.pull.number}.`;
    if (!landed.notes?.trim()) return merged;
    try {
      // The comment is public, and the repository with the issue isn't.
      yield* step.call("notes", github.createIssue({ repo: BLUEPRINTS, title: `Missing facts: ${issue.title}`, body: landed.notes, pull: landed.pull }));
      return `${merged} The builder's notes were reported.`;
    } catch (error) {
      console.error("Factory could not create an issue from the builder's notes.", messageOf(error));
      return `${merged} The builder's notes could not be reported. The hub's log says why.`;
    }
  }
  throw new Error(`The change was not ready after ${MAX_REPAIRS} repairs.\n${findings}`);
});

/** The builder that the issue asks for. */
const requested = ({ body }: Issue) => builders[/^Builder: (\w+)\s*$/m.exec(body ?? "")?.[1] ?? ""] ?? builder;

/** Builds the change, or repairs it, on the latest default branch. */
async function* build(step: StepRunner, key: string, work: Work | undefined, findings: string | undefined, agent = builder): AsyncGenerator<any, Work> {
  const base = yield* step.call(`main:${key}`, github.base());
  const change = yield* step.call(`edit:${key}`, edit(agent, {
    at: work?.pull ?? base, base, secrets, context: { findings, notes: work?.notes }, notes: work?.notes ? `${NOTES}\n${KEEP_NOTES}` : NOTES,
  }));
  const pull = yield* step.call(`publish:${key}`, github.publish(change));
  // A build that gave no answer keeps the earlier notes. An empty answer removes them.
  return { pull, notes: change.notes ?? work?.notes };
}

/**
 * Merges the pull request while the job has the merge lock. Resolves to the merged version, or to the `findings` that the
 * builder has to repair.
 */
async function* land(step: StepRunner, round: string, work: Work, verdicts: Verdicts): AsyncGenerator<any, Work & { findings?: string }> {
  let { pull } = work;
  let { checks } = verdicts;
  let approvals: (Review | CommandResult)[] = [verdicts.live!, verdicts.opinion];

  for (let attempt = 0; attempt <= MAX_UPDATES; attempt++) {
    const key = `${round}:${attempt}`;
    const main = yield* step.call(`latest:${key}`, github.base());
    if (main.sha !== pull.base) {
      const updated = yield* step.call(`update:${key}`, github.update(pull, main));
      if (updated.status === "merged") {
        // The review and the live tests still count, because the merge had no conflict.
        pull = updated.pull;
        checks = yield* step.call(`recheck:${key}`, github.checks(pull, MERGE_CHECKS));
        work = { ...work, pull };
      } else {
        // All jobs change the same lists and the same generated Blood SDK. The job keeps the lock, so that another merge
        // can't cause the next conflict. The live tests don't run again, because the resource stays as it was.
        work = yield* build(step, `merge:${key}`, { ...work, pull }, CONFLICT);
        pull = work.pull;
        const [rechecked, opinion] = yield* step.all(`reverify:${key}`, [
          step.call(`recheck:${key}`, github.checks(pull, MERGE_CHECKS)),
          step.call(`rereview:${key}`, review(reviewer, { at: pull, secrets, container: small, context: { task: "You approved this change before. Only check how the builder resolved the conflicts with the default branch." } })),
        ]);
        yield* report(step, `rereport:${key}`, pull, { checks: rechecked, opinion });
        checks = rechecked;
        approvals = [opinion];
        const findings = problems({ opinion });
        if (findings) return { ...work, findings };
      }
      const findings = problems({ checks });
      if (findings) return { ...work, findings };
      // Someone pushed to the default branch in the meantime.
      if (checks.conflict) continue;
    }
    if (yield* step.call(`merge:${key}`, github.merge(pull, [...(checks ? [checks] : []), ...approvals]))) return work;
  }
  throw new Error(`The default branch kept moving after ${MAX_UPDATES} updates.`);
}

/** The live tests that didn't pass, from the JSON that e2e.mjs prints. */
const failedTests = ({ code, stdout, stderr }: CommandResult) => {
  if (code === 0) return [];
  try {
    const tests = JSON.parse(stdout) as { name: string; status: string }[];
    const failed = tests.filter(({ status }) => status !== "passed").map(({ name, status }) => `- ${name} (${status})`);
    return [`The live tests didn't pass.\n${failed.join("\n")}\n\nThe end of their output:\n${stderr.slice(-8_000)}`];
  } catch {
    return [`The live tests ${code === null ? "timed out" : "stopped without a result"}.\n${stderr.slice(-8_000)}`];
  }
};

/** What the builder has to repair. A conflict isn't part of it, because `land` resolves it. */
const problems = ({ checks, live, opinion }: Partial<Verdicts>) => [
  ...(checks?.failed.length ? [`GitHub Actions failed on ${checks.commit}. Fix ${checks.failed.join(", ")}.`] : []),
  ...(live ? failedTests(live) : []),
  ...(opinion && opinion.verdict !== "approved" ? [opinion.summary] : []),
].join("\n\n") || undefined;

/** Posts the results of a version on the pull request. They are public, so the output of the live tests stays out. */
async function* report(step: StepRunner, key: string, pull: github.PullRequest, { checks, live, opinion }: Verdicts): AsyncGenerator<any, void> {
  const lines = [
    `### Review of ${pull.head}`,
    `**${opinion.verdict === "approved" ? "Approved" : "Needs a fix"}.** ${opinion.summary}`,
    [
      ...(live ? [`- Live tests: ${live.code === 0 ? "passed" : "failed"}`] : []),
      ...(checks?.passed ?? []).map((name) => `- ${name}: passed`),
      ...(checks?.failed ?? []).map((name) => `- ${name}: failed`),
      ...(checks?.conflict ? ["- The change conflicts with the default branch"] : []),
    ].join("\n"),
  ];
  try {
    yield* step.call(key, github.comment(lines.join("\n\n"), { on: pull }));
  } catch {
    // A locked pull request can't get comments. That must not stop the job.
  }
}

const messageOf = (error: unknown) => ((error as Error).cause as Error | undefined)?.message ?? (error as Error).message;
