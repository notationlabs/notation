import { ResourceCreationUnknownError } from "./resource-operation";

/**
 * What a `create` yields when it needs something from its caller. The caller
 * decides how to get it, for example with a prompt in a terminal.
 */
export type CreateRequest = {
  /** Asks a person for a value that they get from a web page. */
  kind: "ask";
  /** The URL of the web page. */
  page: string;
  /** What to do on the page, as one or more sentences. */
  instructions: string;
  /** Why `create` refused the previous value. */
  problem?: string;
};

/**
 * What the caller sends back. The value can be a secret, so a caller must
 * not log or save it.
 */
export type CreateAnswer =
  | { kind: "answer"; value: string }
  | {
      kind: "declined";
      /** Why there is no answer, if not because the person gave no value. */
      reason?: string;
    };

export type AnswerRequest = (request: CreateRequest) => Promise<CreateAnswer>;

/** A `create` that can make requests to its caller before it returns. */
export type CreateConversation<Created> = AsyncGenerator<
  CreateRequest,
  Created,
  CreateAnswer
>;

/** Thrown by `ask` when it gets no value, also when nobody can be asked. */
export class ResourceDeclinedError extends Error {
  readonly _tag = "ResourceDeclinedError" as const;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ResourceDeclinedError";
  }

  static is(error: unknown): error is ResourceDeclinedError {
    return (
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      error._tag === "ResourceDeclinedError"
    );
  }
}

/**
 * Asks a person for a value of one line from inside a `create`, as
 * `const value = yield* ask({ page, instructions })`. To refuse a value, ask
 * again with a `problem`.
 *
 * Call it before `create` changes the provider, because state shows no
 * unfinished create while `ask` waits. The value is not saved. If the deploy
 * stops, or `create` is attempted again, `create` runs from the start and asks
 * again. After an attempt that set a callback context, `ask` throws
 * `ResourceCreationUnknownError`.
 */
export async function* ask(
  request: Omit<CreateRequest, "kind">,
): CreateConversation<string> {
  const answer = yield { kind: "ask", ...request };
  if (answer.kind === "answer") return answer.value;
  throw new ResourceDeclinedError(
    `${answer.reason ?? "No value was given."} ${request.instructions} ${request.page}`,
  );
}

/**
 * Refuses the requests of a `create` that has a callback context. An earlier
 * attempt has then changed the provider, and may have made the resource.
 */
export const tooLateToAsk: AnswerRequest = async () => {
  throw new ResourceCreationUnknownError(
    "The create asked for a value after it changed the provider, so the resource may exist.",
  );
};

/** The `reason` of an answer when nobody can be asked, such as in CI. */
export const NOBODY_TO_ASK =
  "This needs a person, and nobody can be asked here.";

/**
 * Runs a `create` to its result, and passes each of its requests to `answer`.
 * Without `answer`, every request is declined.
 */
export async function finishCreate<Created>(
  created: Promise<Created> | CreateConversation<Created>,
  answer: AnswerRequest = async () => ({
    kind: "declined",
    reason: NOBODY_TO_ASK,
  }),
): Promise<Created> {
  if (!isConversation(created)) return created;
  let next = await created.next();
  while (!next.done) {
    let reply: CreateAnswer;
    try {
      reply = await answer(next.value);
    } catch (error) {
      // Throws the error inside the generator, so that its `finally` blocks run.
      next = await created.throw(error);
      continue;
    }
    next = await created.next(reply);
  }
  return next.value;
}

function isConversation<Created>(
  created: Promise<Created> | CreateConversation<Created>,
): created is CreateConversation<Created> {
  return (
    typeof created === "object" &&
    created !== null &&
    Symbol.asyncIterator in created
  );
}
