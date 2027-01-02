import type { Style } from "../style";
import type {
  ResourceFinishedEvent,
  RunEvent,
  RunFinishedEvent,
  WaitingEvent,
} from "./run-events";
import {
  indent,
  row,
  statusSymbol,
  tally,
  wrap,
  type Action,
  type Count,
} from "./row";
import type { Block, Screen } from "./screen";
import { nounOf } from "./plan-view";
import { lagLines } from "./lag";
import { noticeLines } from "./notice";
import { providerName } from "./provider";

/** A change that takes less time than this appears once it's finished. */
const APPEAR_AFTER = 300;
/** When a wait gets an explanation, and when CI prints a row for it. */
const EXPLAIN_AFTER = 15_000;
/** How long CI can go without a line of output. */
const QUIET_TIME = 20_000;
const FRAME = 125;
const spinnerFrames = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";

type Entry = {
  id: string;
  action: Action;
  startedAt: number;
  drifted?: boolean;
  wait?: WaitingEvent;
  explained?: boolean;
  result?: ResourceFinishedEvent;
};

export type RunViewOptions = {
  screen: Screen;
  style: Style;
  workflow: "deploy" | "destroy";
  /** The app and stage, such as `orders:dev`. */
  deploymentId: string;
  /** The command that runs the same thing again. */
  again: string;
  /** Also prints a row for each resource that was only read. */
  verbose?: boolean;
  /**
   * Goes above the first row, and on the same line as the result when
   * nothing changed. Watch uses it, because it repeats runs often.
   */
  heading?: string;
  now?: () => number;
};

export type RunView = {
  emit: (event: RunEvent) => void;
  print: (...lines: string[]) => void;
  /** See `Screen.pause`. */
  pause: Screen["pause"];
  /** Prints the heading, if nothing has printed it yet. */
  head: () => void;
  /** Prints the result and closes the screen. */
  finish: () => void;
  /** Prints what a stopped run did, and closes the screen. */
  stop: () => void;
  close: () => void;
};

const operations: Record<string, Action> = {
  create: "create",
  update: "update",
  delete: "delete",
  rotate: "update",
};

const past = {
  deploy: { done: "Deployed", failed: "Failed to deploy" },
  destroy: { done: "Destroyed", failed: "Failed to destroy" },
} as const;

/** Shows a deploy or a destroy, from the events of the reconciler. */
export function createRunView(opts: RunViewOptions): RunView {
  const { screen, style, workflow, deploymentId, again } = opts;
  const now = opts.now ?? Date.now;
  const began = now();
  const entries = new Map<string, Entry>();
  // In the order that the rows appear.
  const order: Entry[] = [];
  const decided = new Map<string, { action?: Action; drifted: boolean }>();
  const looked = new Set<string>();
  const results: ResourceFinishedEvent[] = [];
  let total: number | undefined;
  let result: RunFinishedEvent | undefined;
  let lastPrint = now();
  const warned = new Set<string>();
  let holding = false;
  let headed = false;

  const timer = setInterval(tick, screen.live ? FRAME : 1_000);
  timer.unref();

  function emit(event: RunEvent) {
    switch (event.event) {
      case "reconciler.run.started":
        total = event.total;
        break;
      case "reconciler.deploy.decision":
        looked.add(event.resourceId);
        decided.set(event.resourceId, decisionOf(event.decision));
        break;
      case "reconciler.operation.lifecycle":
        onOperation(event);
        break;
      case "reconciler.operation.waiting": {
        const entry = entries.get(event.resourceId);
        if (entry) entry.wait = event;
        break;
      }
      case "reconciler.resource.finished":
        onFinished(event);
        break;
      case "reconciler.run.finished":
        result = event;
        break;
      case "reconciler.drift.detected":
        break;
      case "reconciler.hold.waiting":
        holding = true;
        if (!screen.live) print("Waiting for another run to finish");
        break;
      default: {
        const notice = noticeLines(style, event, screen.columns);
        if (notice.length > 0) print(...notice);
        if ("resourceId" in event) warned.add(event.resourceId);
      }
    }
    draw();
  }

  function onOperation(
    event: Extract<RunEvent, { event: "reconciler.operation.lifecycle" }>,
  ) {
    holding = false;
    looked.add(event.resourceId);
    const action = operations[event.operation];
    if (event.status !== "start") return;
    if (!action) return;
    if (entries.has(event.resourceId)) return;
    const decision = decided.get(event.resourceId);
    entries.set(event.resourceId, {
      id: event.resourceId,
      // A replace starts with a create or a delete.
      action: decision?.action === "replace" ? "replace" : action,
      drifted: decision?.drifted,
      startedAt: now(),
    });
  }

  function onFinished(event: ResourceFinishedEvent) {
    looked.add(event.resourceId);
    results.push(event);
    if (event.outcome === "not-run" || event.outcome === "needs-approval") {
      return;
    }
    if (event.outcome === "unchanged" || event.outcome === "kept") {
      // A warning has already said why the resource is left in place.
      if (event.outcome === "kept" && warned.has(event.resourceId)) return;
      if (opts.verbose || event.outcome === "kept") {
        print(
          event.outcome === "kept"
            ? `${style("yellow", "!")} ${style("bold", event.resourceId)}  left in place${event.oldCopy === "deleted" ? ", and its old copy deleted" : ""}`
            : `${style("dim", "·")} ${style("bold", event.resourceId)}  ${style("dim", "unchanged")}`,
        );
      }
      return;
    }
    let entry = entries.get(event.resourceId);
    if (!entry) {
      entry = {
        id: event.resourceId,
        action: event.action ?? "update",
        startedAt: now() - event.durationMs,
      };
      entries.set(event.resourceId, entry);
    }
    if (event.action) entry.action = event.action;
    entry.result = event;
    show(entry);
    if (!screen.live) print(...lines(entry));
  }

  function show(entry: Entry) {
    if (!order.includes(entry)) order.push(entry);
  }

  function print(...text: string[]) {
    if (opts.heading && !headed) text.unshift(opts.heading);
    headed = true;
    screen.print(...text);
    lastPrint = now();
  }

  function tick() {
    if (screen.live) return draw();
    for (const entry of entries.values()) {
      if (
        !entry.result &&
        !entry.explained &&
        now() - entry.startedAt >= EXPLAIN_AFTER
      ) {
        entry.explained = true;
        print(...lines(entry));
      }
    }
    if (now() - lastPrint >= QUIET_TIME) {
      const running = [...entries.values()].filter(({ result }) => !result);
      print(
        running.length > 0
          ? `Still waiting for ${running.map(({ id }) => id).join(", ")}, ${seconds(now() - began, 0)}s`
          : statusText(),
      );
    }
  }

  function draw() {
    if (!screen.live) return;
    for (const entry of entries.values()) {
      if (now() - entry.startedAt >= APPEAR_AFTER) show(entry);
    }
    const frame =
      spinnerFrames[Math.floor(now() / FRAME) % spinnerFrames.length]!;
    screen.draw(
      blocks(),
      `${style("cyan", frame)} ${statusText()}  ${style("dim", `${seconds(now() - began, 0)}s`)}`,
    );
  }

  function blocks(): Block[] {
    const rows = order.map((entry) => ({
      key: entry.id,
      lines: lines(entry),
      done: entry.result !== undefined,
    }));
    return opts.heading && !headed && rows.length > 0
      ? [{ key: "heading", lines: [opts.heading], done: true }, ...rows]
      : rows;
  }

  function statusText(): string {
    if (holding) return "Waiting for another run to finish";
    const done = results.filter(({ outcome }) =>
      ["created", "updated", "replaced", "deleted"].includes(outcome),
    ).length;
    const failed = results.filter(({ outcome }) => outcome === "failed").length;
    const of = total === undefined ? "" : ` of ${total}`;
    return [
      workflow === "destroy"
        ? `${done}${of} deleted`
        : `${looked.size}${of} checked`,
      ...(workflow === "deploy" && done > 0 ? [`${done} changed`] : []),
      ...(failed > 0 ? [`${failed} failed`] : []),
    ].join(", ");
  }

  /** The row of a resource, and the lines below it. */
  function lines(entry: Entry): string[] {
    const { id, action, wait } = entry;
    if (!entry.result) return runningLines(entry);
    const { outcome, durationMs } = entry.result;
    const time = seconds(durationMs, 1);
    if (outcome === "failed") {
      return [
        row(style, action, id, { status: "failed", seconds: time }),
        ...failureDetails(entry.result),
      ];
    }
    const title = row(style, action, id, {
      seconds: time === "0.0" ? undefined : time,
    });
    return [
      entry.drifted
        ? `${title}  Drift: ${style("yellow", "changed outside Notation")}`
        : title,
      // The advice stays when the wait ends, so that the rows below it don't
      // move.
      ...(entry.explained && screen.live && wait
        ? details(waitDetails(wait, id))
        : []),
    ];
  }

  function runningLines(entry: Entry): string[] {
    const { id, action, wait, startedAt } = entry;
    const age = now() - startedAt;
    const explain = age >= EXPLAIN_AFTER;
    const title = row(style, action, id, {
      status: explain && wait ? "waiting" : "running",
      seconds: seconds(age, 0),
    });
    if (!wait) return [title];
    if (!explain) {
      const waiting = /^Waiting /.test(wait.message)
        ? `w${wait.message.slice(1)}`
        : "waiting";
      return [`${title}, ${waiting}`];
    }
    entry.explained = true;
    return [title, ...details(waitDetails(wait, id))];
  }

  function details(text: string[]): string[] {
    return indent(text.flatMap((line) => wrap(line, screen.columns - 2)));
  }

  function waitDetails(wait: WaitingEvent, id: string): string[] {
    return [
      wait.message.replace(/^Waiting for /, "Waiting for: "),
      ...(wait.cause ? [`${providerName(id)}: ${wait.cause}`] : []),
      ...(wait.advice ? [check(wait.advice)] : []),
    ];
  }

  function failureDetails({
    action,
    error,
    declaredAt,
    exists,
    oldCopy,
    resourceType,
  }: ResourceFinishedEvent): string[] {
    const call = error?.call;
    const request = call && [
      "method" in call ? `${call.method} ${call.path}` : call.command,
      ...(call.status === undefined ? [] : [`status ${call.status}`]),
      ...(call.code === undefined ? [] : [call.code]),
    ];
    const source = call ? `${call.provider}: ` : "";
    const advice = error?.advice;
    // Set if Notation gave up waiting. The provider's own words are then the
    // last answer that it gave.
    const answer =
      error?.cause && !error.message.includes(error.cause)
        ? error.cause
        : undefined;
    return details([
      ...(error ? [answer ? error.message : `${source}${error.message}`] : []),
      ...(answer ? [`${source}${answer}`] : []),
      ...(request ? [`Request: ${request.join(", ")}`] : []),
      ...(advice ? [check(advice)] : []),
      ...(declaredAt ? [`Source: ${declaredAt}`] : []),
      ...(oldCopy === "kept"
        ? [`Old ${nounOf(resourceType)}: still in place`]
        : []),
      ...(oldCopy === "deleted"
        ? [`Old ${nounOf(resourceType)}: deleted`]
        : []),
      ...(exists && action === "create"
        ? ["The resource was created, and the next deploy continues with it"]
        : []),
    ]);
  }

  function finish() {
    clearInterval(timer);
    const failed = results.filter(({ outcome }) => outcome === "failed");
    const notRun = results.filter(({ outcome }) => outcome === "not-run");
    const needsApproval = results.filter(
      ({ outcome }) => outcome === "needs-approval",
    );
    const ok = result ? result.status === "ok" : failed.length === 0;
    const time = seconds(result?.durationMs ?? now() - began, 1);
    const changed = order.length > 0;
    const out: string[] = [];
    if (opts.heading && ok && !changed) {
      screen.finish([], `${headed ? "" : `${opts.heading}  `}No changes`);
      return;
    }

    // A failure that other rows followed is repeated, next to the result.
    const lastFailure = order.findLastIndex(
      (entry) => entry.result?.outcome === "failed",
    );
    if (lastFailure >= 0 && lastFailure < order.length - 1) {
      out.push(
        "",
        ...order
          .filter((entry) => entry.result?.outcome === "failed")
          .flatMap(lines),
      );
    }
    if (notRun.length > 0) {
      out.push(
        "",
        ...notRun.flatMap((event) => [
          row(style, event.action ?? "update", event.resourceId, {
            status: "not-run",
          }),
          ...details([
            event.needs?.length
              ? `not run because it needs ${event.needs.join(", ")}`
              : "not run",
          ]),
        ]),
      );
    }
    if (needsApproval.length > 0) {
      out.push(
        "",
        ...needsApproval.flatMap((event) => [
          `${style("yellow", "!")} ${style(["yellow", "bold"], event.resourceId)}  ${style("dim", "not replaced, because it needs approval")}`,
          ...details([`Replacing it also deletes its ${event.deletes}`]),
        ]),
      );
    }
    if (changed || out.length > 0) out.push("");
    out.push(
      resultLine(ok, changed, time),
      ...(result?.error ? details([result.error.message]) : []),
      ...counts(),
    );
    const lag = lagLines(
      style,
      results.map((event) => ({ ...event, id: event.resourceId })),
    );
    if (ok && lag.length > 0) out.push("", ...lag);
    const urls = urlLines(style, result?.urls);
    if (ok && urls.length > 0) out.push("", ...urls);
    if (failed.length > 0) {
      out.push("", "Fix the error, then run:", `  ${style("cyan", again)}`);
    } else if (needsApproval.length > 0) {
      const replace = needsApproval.map(
        (event) => `--replace ${event.replace}`,
      );
      out.push(
        "",
        "To approve it, run:",
        `  ${style("cyan", [again, ...replace].join(" "))}`,
      );
    }
    screen.finish(blocks(), ...out);
  }

  function resultLine(ok: boolean, changed: boolean, time: string): string {
    const mark = ok ? style("green", "✓") : statusSymbol(style, "failed");
    const text = !ok
      ? `${past[workflow].failed} ${deploymentId} after ${time}s`
      : changed
        ? `${past[workflow].done} ${deploymentId} in ${time}s`
        : workflow === "deploy"
          ? `No changes to ${deploymentId}, checked in ${time}s`
          : `Nothing to destroy in ${deploymentId}`;
    return `${mark} ${style("bold", text)}`;
  }

  function counts(): string[] {
    const kinds: [ResourceFinishedEvent["outcome"], Count["kind"], string][] = [
      ["failed", "failed", "failed"],
      ["not-run", "not-run", "not run"],
      ["needs-approval", "kept", "not replaced"],
      ["created", "create", "created"],
      ["updated", "update", "updated"],
      ["replaced", "replace", "replaced"],
      ["deleted", "delete", "deleted"],
      ["kept", "kept", "left in place"],
      ["unchanged", "unchanged", "unchanged"],
    ];
    return tally(
      style,
      kinds.map(([outcome, kind, text]) => {
        const count = results.filter(
          (event) => event.outcome === outcome,
        ).length;
        return {
          count,
          kind,
          text: `resource${count === 1 ? "" : "s"} ${text}`,
        };
      }),
    );
  }

  function stop() {
    clearInterval(timer);
    const started = [...entries.values()].filter(({ result }) => !result);
    const stopped = started.map((entry) =>
      row(style, entry.action, entry.id, { status: "stopped" }),
    );
    const finished = blocks().filter(({ done }) => done);
    const nothing = finished.length === 0 && started.length === 0;
    screen.finish(
      finished,
      ...stopped,
      ...(nothing ? [] : [""]),
      style("bold", `Stopped the ${workflow} of ${deploymentId}`),
      ...(nothing ? ["  Nothing was changed"] : []),
      "",
      "To continue, run:",
      `  ${style("cyan", again)}`,
    );
  }

  return {
    emit,
    print,
    pause: screen.pause,
    head() {
      if (opts.heading && !headed) print();
    },
    finish,
    stop,
    close() {
      clearInterval(timer);
      screen.close();
    },
  };
}

/** Turns "Check that the role exists." into "Check: the role exists". */
function check(advice: string): string {
  return `Check: ${advice.replace(/^Check (that )?/, "").replace(/\.$/, "")}`;
}

/** The public URLs, each on its own line after the ID of its resource. */
export function urlLines(
  style: Style,
  urls: Record<string, string | string[]> = {},
): string[] {
  return Object.entries(urls).flatMap(([id, url]) =>
    [url].flat().map((each) => `${id}: ${style("cyan", each)}`),
  );
}

function decisionOf(decision: string): { action?: Action; drifted: boolean } {
  const drifted = decision === "drift-update" || decision === "drift-replace";
  if (decision.endsWith("replace")) return { action: "replace", drifted };
  if (decision.endsWith("update")) return { action: "update", drifted };
  if (decision === "create" || decision === "drift-recreate") {
    return { action: "create", drifted };
  }
  return { drifted };
}

function seconds(ms: number, digits: number): string {
  return digits === 0
    ? String(Math.floor(ms / 1000))
    : (ms / 1000).toFixed(digits);
}
