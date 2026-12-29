import type {
  DurableObject,
  DurableObjectNamespace,
  DurableObjectState,
  Request,
  Response,
  WorkerVersionMetadata,
} from "@cloudflare/workers-types";

export type StateEnv = {
  STATE_DO: DurableObjectNamespace;
  STATE_TOKEN: string;
  /** Also accepted. For a rotation of the token. */
  STATE_TOKEN_NEXT?: string;
  VERSION: WorkerVersionMetadata;
};

/** The Durable Object with the state of a deployment. Bind it as `STATE_DO`. */
export declare class State implements DurableObject {
  constructor(ctx: DurableObjectState, env: StateEnv);
  fetch(request: Request): Promise<Response>;
}

/** Checks the token, and passes each request to the `State` of its deployment. */
declare const coordinator: {
  fetch(request: Request, env: StateEnv): Promise<Response>;
};
export default coordinator;
