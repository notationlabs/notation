import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  SchemaStructureError,
  ValueValidationError,
} from "@notation/resource";
import { VersionConflict } from "@notation/state";
import { AwsTargetError } from "../aws-target";
import { ApprovalRequiredError, UnapprovedLoss } from "../approval";
import { ResourceCycleError } from "../cycles";
import { SourcePrefetchError } from "../prefetch";
import { ResourceTypeChangedError } from "../resource-type";
import { DeploymentHoldLostError } from "./deployment-hold";
import { ResourcesFailedError } from "./graph";
import { registerErrorClass } from "./sdk";

// @notation/durable rebuilds a recorded error from the class registered under its
// name, so `instanceof` only holds for registered classes.
registerErrorClass("VersionConflict", VersionConflict);
registerErrorClass(
  "ResourceOperationPendingError",
  ResourceOperationPendingError,
);
registerErrorClass("ResourceNotFoundError", ResourceNotFoundError);
registerErrorClass("ResourceAlreadyExistsError", ResourceAlreadyExistsError);
registerErrorClass("ValueValidationError", ValueValidationError);
registerErrorClass("SchemaStructureError", SchemaStructureError);
registerErrorClass("ResourceTypeChangedError", ResourceTypeChangedError);
registerErrorClass("ResourceCycleError", ResourceCycleError);
registerErrorClass("SourcePrefetchError", SourcePrefetchError);
registerErrorClass("DeploymentHoldLostError", DeploymentHoldLostError);
registerErrorClass("ResourcesFailedError", ResourcesFailedError);
registerErrorClass("AwsTargetError", AwsTargetError);
registerErrorClass("ApprovalRequiredError", ApprovalRequiredError);
registerErrorClass("UnapprovedLoss", UnapprovedLoss);
