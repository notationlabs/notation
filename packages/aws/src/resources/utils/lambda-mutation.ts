import { AwsError } from "@notation/blueprints-aws-lambda";
import { ResourceOperationPendingError } from "@notation/resource";

// Lambda refuses a call with InvalidParameterValueException and one of these
// messages while the function's role, or a policy just attached to it, has not
// propagated through IAM. The function blueprint notes that a new role can't
// be assumed for some seconds, and the IAM role-policy blueprint that a policy
// can take a few seconds to apply. The function blueprint also proves that
// CreateFunction's refusal of a dead-letter queue and
// UpdateFunctionConfiguration's refusal of a VPC clear once the role's new
// permissions apply, and the event-source-mapping blueprint proves the same
// for CreateEventSourceMapping. That CreateFunction's refusal of a VPC clears
// is not yet backed by a blueprint. Lambda gives the same messages for a role
// that is wrong, so a call with a wrong role is retried until the reconciler
// gives up.
const IAM_PROPAGATION_MESSAGES = [
  "The role defined for the function cannot be assumed by Lambda.",
  "The provided execution role does not have permissions",
  "The function execution role does not have permissions",
];

/**
 * Returns a pending error, so that the reconciler retries, when a Lambda call
 * failed because IAM has not propagated the function's role or its policies
 * yet. Returns undefined for any other error.
 */
export function iamPropagationError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  const propagating =
    error instanceof AwsError &&
    error.code === "InvalidParameterValueException" &&
    IAM_PROPAGATION_MESSAGES.some((start) => error.message.startsWith(start));
  if (!propagating) return undefined;
  return new ResourceOperationPendingError(
    "Waiting for IAM role to propagate",
    { retryAfterMs: 1_000, cause: error },
  );
}
