import type { ReconcilerEvent } from "@notation/core";

export type RunEvent = ReconcilerEvent;
type EventOf<Name extends ReconcilerEvent["event"]> = Extract<
  ReconcilerEvent,
  { event: Name }
>;
export type WaitingEvent = EventOf<"reconciler.operation.waiting">;
export type ResourceFinishedEvent = EventOf<"reconciler.resource.finished">;
export type RunFinishedEvent = EventOf<"reconciler.run.finished">;
