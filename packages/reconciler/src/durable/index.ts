/**
 * The durable reconciler driver: `deploy` and `destroy` as generators that a
 * @notation/durable workflow composes, and the store-backed state they run against.
 *
 * Step keys are persisted: a redelivery matches its cached work by
 * key, so changing one re-executes the work behind it. The shapes in use are:
 *
 *   notation:providers         @notation/core's list of provider
 *                              packages to load
 *   notation:providers:<package>:emit   warning for a package that
 *                              fails to load
 *   notation:validate          deploy's check of known params, before
 *                              any change
 *   notation:overrides         deploy's check of the `--replace` and
 *                              `--credential` overrides,
 *                              inside the deployment hold, only with
 *                              overrides
 *   notation:recorded-outputs  the outputs that `~state` refs read, from
 *                              state at the start of the deploy
 *   notation:deploy:<id>:*     per-resource reconciliation steps
 *   notation:deploy:<id>:placeholder:*   the first pass over a cycle, for
 *                              a placeholder
 *   notation:deploy:<id>:settle:<n>:*    pass <n> after the first over a
 *                              cycle
 *   notation:destroy:<id>:*    per-resource deletion steps
 *   notation:cleanup           the `step.dag` of the deletes of deploy's
 *                              cleanup, or of destroy
 *   notation:orphans:list      the one read of persisted state by
 *                              deploy's cleanup, or by destroy
 *   notation:orphans:<id>:*    the delete of an orphan, by deploy's
 *                              cleanup or by destroy
 *   notation:retired:<id>:*    the delete of the retired instances of a
 *                              record in code, by deploy's cleanup
 *   *:retired:<n>:*            the delete of a record's retired instance
 *                              <n>, oldest first
 *   *:physical-names           the names that deploy generates for a
 *                              resource, or for its replacement
 *   *:create:remote:effect:<n> one create attempt, as a step.effect
 *   *:remote:attempt:<n>       one read, update or delete attempt
 *   *:remote:retry-delay:<n>   the wait between two attempts
 *   *:emit:<event>[:<operation>:<status>]   event delivery checkpoint
 *   notation:hold:<step>:<n>   deployment hold: inspect, now, acquire and
 *                              wait, in attempt <n> to acquire it
 *   notation:hold:emit:*       the event that the run waits for the hold
 *   notation:hold:release      the release of the deployment hold
 *   state:persist:<id>         conditional create or update of a resource
 *                              record
 *   state:persist:<id>:creating   conditional write of the "creating"
 *                              record, before a create is attempted
 *   state:persist:<id>:taken-over conditional write of the record of a
 *                              resource that create took over
 *   state:persist:<id>:restored   conditional write of the record that a
 *                              failed create started from or that the
 *                              replaced resource had, or removal of the
 *                              "creating" record if there is none
 *   state:persist:<id>:retired:<n>   conditional write that removes
 *                              retired instance <n> from the record
 *   state:delete:<id>          conditional removal of one
 *   state:<write>:<id>:settle:<n>        a write in pass <n> over a cycle
 *   state:<write>:<id>[:<stage>]:after-takeover   a write that follows a
 *                              takeover, with one :after-takeover for each
 *                              takeover it follows
 *   state:delete:<id>:replace:<replaced id>   the removal of a dependent
 *                              that blocks the delete of <replaced id>
 *   *:replace:delete:*         delete-first replacement, first half: the
 *                              delete
 *   *:replace:create:*         replacement: the create. In a delete-first
 *                              replacement, a read of the removed record
 *                              comes first
 *   *:replace:create:retired-at   the time when a create-first
 *                              replacement retires the resource
 *   *:create:find              the find, before a create, of a resource
 *                              that already exists
 *   *:create:creating-read:*   the read, before a create that starts from a
 *                              "creating" record, of the resource that an
 *                              earlier create may have made
 *   *:create:existing          the find of a resource that the provider
 *                              reported as already existing
 *   *:delete:find              the find of the resource of a "creating"
 *                              record, before a delete
 *   *:create:takeover:read:*   the read of a resource that create took over
 *   *:source-read:read         the `read` of a source, with its warnings
 *   *:credential-passed:<name>:passed   the version of a value that
 *                              `--credential` passed
 *   *:credential:<name>:rotate the rotate of a credential that a resource
 *                              needs, before deploy reaches that resource
 *   *:taken-over:*             the decision and change that follow a
 *                              takeover
 *
 * Opening a store has no step key.
 *
 * Effect IDs are persisted in the same way. A create attempt's effect ID is
 * notation:create:<execution id>:<resource id>:<n>, with both IDs
 * URI-encoded. A create that follows a takeover in the same execution adds
 * /taken-over to the execution ID of the create that took the resource over,
 * so a create after a second takeover uses
 * <execution id>/taken-over/taken-over.
 *
 * An <id> inside a scope is URI-encoded, so the `:` delimiter is unambiguous.
 * The state: keys are store-handle keys and so are not scope-prefixed: a
 * store outlives the scope that opened it, which is why they carry the
 * resource id themselves.
 *
 * Store names are persisted identifiers too, and carry the "notation/"
 * prefix so they cannot collide with an application's stores on a shared
 * store client. This driver owns:
 *
 *   notation/resource-state    one record per live resource
 *   notation/deployment-hold   one hold per deployment
 */
import "./errors";
export { deploy } from "./deploy";
export { destroy } from "./destroy";
export { DEFAULT_CONCURRENCY } from "./cleanup";
export { ResourcesFailedError } from "./graph";
export {
  DEPLOYMENT_HOLD_LEASE_DURATION,
  DEPLOYMENT_HOLD_RENEW_INTERVAL,
  DeploymentHoldLostError,
  keepDeploymentHold,
  type DeploymentHoldLease,
} from "./deployment-hold";
export { DurableStateBackend } from "./state-backend";
export { deploymentHoldStore, resourceStateStore } from "./stores";
export {
  type DurableDeployOptions,
  type DurableWorkflowOptions,
} from "./types";
export type { DurableStep } from "./sdk";
