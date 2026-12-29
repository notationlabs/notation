import {
  ApprovalRequiredError,
  resolveDeploymentId,
  reviewApp,
  type AppReview,
  type Overrides,
  type PlanNode,
  type PreparedApp,
  type RunApproval,
} from "@notation/core";
import { CliError, ExitCode, withoutChanges } from "./cli-error";
import { confirm } from "./confirm";
import { isInteractive } from "./environment";
import { createJsonOutput, type OutputMode } from "./output";
import {
  hasChanges,
  losesData,
  mayNotHappen,
  planRows,
} from "./render/plan-view";
import { styler } from "./style";

type ApprovalOptions = {
  app: PreparedApp;
  workflow: "deploy" | "destroy";
  output: OutputMode;
  /** Approves every loss without a question. */
  yes?: boolean;
  /** The code of a list that an earlier run printed. */
  approve?: string;
  /** The command with the user's flags, to which `--approve` is added. */
  command: string;
  overrides?: Overrides;
  /** The AWS account and region that the user confirmed. */
  confirmTarget?: string;
  runtime?: Parameters<typeof reviewApp>[0]["runtime"];
};

/**
 * Returns the approval for a run, or undefined for a deploy that loses no
 * data. Asks the user before a deploy that loses data, and before a destroy
 * that deletes anything. If it can't ask, it throws an error with the command
 * that approves exactly this list.
 */
export async function getApproval(
  opts: ApprovalOptions,
): Promise<RunApproval | undefined> {
  const { app, workflow, output } = opts;
  if (opts.yes) return "all";

  const review = await withoutChanges(() =>
    reviewApp({
      deployment: app,
      overrides: opts.overrides,
      confirmTarget: opts.confirmTarget,
      runtime: opts.runtime,
      // The run sends the same warnings again.
      emit: () => {},
    }),
  );
  const losses = review.nodes.filter(losesData);
  // Without an approval, deploy refuses to lose data.
  if (workflow === "deploy" && losses.length === 0) return undefined;
  // The approval of an empty list stops destroy if someone adds a resource.
  if (!hasChanges(review)) return review.approval;
  const { code } = review.approval;
  if (opts.approve === code) return review.approval;

  if (output === "text") {
    const rows = planRows(review, {
      style: styler(),
      columns: process.stdout.columns,
    });
    process.stdout.write(`${rows.join("\n")}\n\n`);
    if (isInteractive() && !opts.approve) {
      const id = resolveDeploymentId(app.deployment);
      if (await confirm(question(workflow, id, losses))) return review.approval;
      throw new CliError("Stopped", {
        exitCode: ExitCode.NeedsApproval,
        details: ["Nothing was changed"],
      });
    }
  }

  const command = `${opts.command} --approve ${code}`;
  if (output !== "text") printRequest(review, opts, output, command);
  throw new CliError(
    opts.approve
      ? `The changes are not the ones that ${opts.approve} approved`
      : `This ${workflow} needs approval`,
    {
      exitCode: ExitCode.NeedsApproval,
      details: [
        "Nothing was changed",
        // The rows above have said this in text.
        ...(output === "text"
          ? []
          : losses.map(
              ({ id, deletes }) => `Deletes ${id} and its ${deletes}`,
            )),
      ],
      fix: {
        text:
          losses.length > 0
            ? "To approve the data loss, run:"
            : `To approve the ${workflow}, run:`,
        command,
      },
    },
  );
}

/** The event for a script that has to approve a run. */
export type ApprovalRequiredEvent = {
  event: "approval.required";
  workflow: "deploy" | "destroy";
  deploymentId: string;
  code: string;
  command: string;
  deletes: {
    id: string;
    type: string;
    decision: PlanNode["decision"];
    data: string | false;
  }[];
};

/**
 * Tells a script what has to be approved, as the last event of a run that
 * doesn't start.
 */
function printRequest(
  review: AppReview,
  { workflow, app }: ApprovalOptions,
  output: Exclude<OutputMode, "text">,
  command: string,
): void {
  const { print, restore } = createJsonOutput(output);
  const event: ApprovalRequiredEvent = {
    event: "approval.required",
    workflow,
    deploymentId: resolveDeploymentId(app.deployment),
    code: review.approval.code,
    command,
    deletes: review.nodes
      .filter((node) => workflow === "destroy" || losesData(node))
      .filter((node) => node.decision !== "keep-orphan")
      .map(({ id, type, decision, deletes }) => ({
        id,
        type,
        decision,
        data: deletes ?? false,
      })),
  };
  print(event);
  restore();
}

function question(
  workflow: "deploy" | "destroy",
  id: string,
  losses: PlanNode[],
): string {
  const start = `${workflow === "deploy" ? "Deploy" : "Destroy"} ${id}`;
  const [first] = losses;
  if (!first) return `${start}?`;
  const may = losses.every(mayNotHappen) ? "maybe " : "";
  return losses.length === 1
    ? `${start} and ${may}delete the ${first.deletes} in ${first.id}?`
    : `${start} and ${may}delete the data in ${losses.length} resources?`;
}

/**
 * Explains a run that stopped because its list changed after the approval,
 * for example because someone else deployed.
 */
export async function withApprovalProblems<T>(
  again: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!ApprovalRequiredError.is(error)) throw error;
    throw new CliError("The list of deletes changed after it was approved", {
      exitCode: ExitCode.NeedsApproval,
      details: ["Nothing was changed"],
      fix: { text: "To review the new list, run:", command: again },
      cause: error,
    });
  }
}
