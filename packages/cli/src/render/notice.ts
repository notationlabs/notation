import type { Style } from "../style";
import { nounOf } from "./plan-view";
import { indent, wrap } from "./row";
import type { RunEvent } from "./run-events";

/** The lines for an event that warns or informs the user, or no lines. */
export function noticeLines(
  style: Style,
  event: RunEvent,
  columns = Infinity,
): string[] {
  const warning = (id: string, text: string) => [
    `${style("yellow", "!")} ${style("bold", id)}`,
    ...indent(wrap(text, columns - 2)),
  ];
  switch (event.event) {
    case "reconciler.create.repeated":
      return warning(
        event.resourceId,
        "An earlier create didn't finish, so there may be another copy that Notation doesn't know about. Look for it at the provider, and delete it.",
      );
    case "reconciler.operation.lifecycle":
      if (event.status !== "skip" || event.reason !== "key-unknown") return [];
      return warning(
        event.resourceId,
        `Notation doesn't know the ID that the provider gave this ${nounOf(event.resourceType)}, so it didn't delete it. Look for it at the provider, and delete it.`,
      );
    case "reconciler.read.invalid-value":
      return warning(
        event.resourceId,
        `${event.field} has a value that Notation doesn't accept: ${event.issues.join(", ")}`,
      );
    case "reconciler.orphan-deletion.skipped": {
      const kept = event.keptDependencies.join(", ");
      return warning(
        event.resourceId,
        `Left in place, because Notation can't load the class ${event.resourceType}${kept ? `. This also keeps ${kept}` : ""}`,
      );
    }
    case "reconciler.provider.load-failed":
      return warning(event.provider, `Can't be loaded: ${event.errorMessage}`);
    case "reconciler.source.warning":
      return warning(event.resourceId, event.message);
    case "reconciler.state.renaming":
      return [
        `Renaming the IDs of ${event.count} resource${event.count === 1 ? "" : "s"} in the state`,
      ];
    case "reconciler.source.notice":
      return wrap(event.message, columns);
    default:
      return [];
  }
}
