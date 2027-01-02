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
 *   notation:approval          deploy checks the list of losses under the hold
 *   notation:resource-ids      upgrade after the approval check
 *   notation:validate          deploy's check of known params, before
 *                              any change
 *   notation:target            the check of the AWS account and region,
 *                              inside the deployment hold
 *   notation:target:save       the write of a target that wasn't saved yet
 *   notation:overrides         deploy's check of the `--replace` and
 *                              `--credential` overrides,
 *                              inside the deployment hold, only with
 *                              overrides
 *   notation:unfinished-reads  which targets of `~state` refs have an
 *                              unfinished read
 *   notation:unfinished:<id>:* that read, before the snapshot below
 *   notation:recorded-outputs  the outputs that `~state` refs read, from
 *                              state at the start of the deploy
 *   notation:apply             the `step.dag` of deploy's apply graph
 *   notation:apply:list        the single read of persisted state by the
 *                              apply graph, to find the records that block
 *                              a delete-first replace. Only made when a
 *                              class blocks the delete of another
 *   notation:apply:finished    the record that every node of the apply
 *                              graph has finished, which a redelivery
 *                              reads before it replays the graph
 *   *:needed                   whether deploy had no value in memory for a
 *                              credential when an operation needed it
 *   *:round:<n>                what a refresh or repair node ran for, in
 *                              each delivery that rotated again
 *   notation:deploy:<id>:*     the decide, replace-delete and apply nodes
 *                              of a resource
 *   notation:deploy:<id>:placeholder:*   those nodes, for the placeholder
 *                              of a cycle
 *   notation:deploy:<id>:full:*   the full-decide and full nodes, which
 *                              decide and update a placeholder with its
 *                              full params
 *   notation:deploy:<id>:replace:dependents:<dependent id>:*   the node
 *                              that deletes a record that blocks the
 *                              delete-first replace of <id>
 *   notation:deploy:<id>:replace:dependents:params:<dependent id>   the
 *                              params that the dependent would be created
 *                              again with, for its `rejectChange`
 *   notation:deploy:<id>:obtain:<consumer id>[:full]:*   the node that
 *                              gets the credentials of <id> that the
 *                              operation of <consumer id> receives. With
 *                              :full, the operation of the second phase
 *                              of the placeholder <consumer id>
 *   notation:deploy:<id>:refresh:<consumer id>[:full]:<versions>:*
 *                              the node that updates <id> to the versions
 *                              of the credentials that the obtain nodes
 *                              of the turn of <consumer id> left.
 *                              <versions> is a hash of those versions
 *   notation:deploy:<id>:repair:<changes>:*   the node that decides <id>
 *                              again after refresh or repair nodes changed
 *                              resources that it depends on. <changes> is
 *                              a hash of those changes
 *   *:recorded-versions        the versions of the credentials in the
 *                              record of a resource that a refresh node
 *                              reads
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
 *   *:placeholder-uses         the read of the records of the placeholders
 *                              that may still use a record that a replace
 *                              deletes
 *   *:dependency-records       the check, by a resource whose record this
 *                              deploy deleted and whose dependency failed,
 *                              that each dependency still has a record
 *   *:blocking:list            the read of persisted state before a
 *                              delete-first replace that a takeover
 *                              decided inside the apply node, or that a
 *                              refresh or repair node decided
 *   *:drift-read:*             the read that checks for drift
 *   *:read:time                when the read was checked against the
 *                              provider's update lag
 *   *:physical-names           the names that deploy generates for a
 *                              resource, or for its replacement
 *   *:create:remote:effect:<n> one create attempt, as a step.effect. It
 *                              ends early when create asks a question
 *   *:create:remote:effect:<n>:<q>   the rest of the attempt after <q>
 *                              questions
 *   *:create:ask:<n>[:<q>]     the wait for the answer to the question that
 *                              ended that effect. Does not save the answer
 *   *:remote:attempt:<n>       one read, update or delete attempt
 *   *:remote:retry-delay:<n>   the wait between two attempts
 *   *:delete:read:*            the read after an explicit delete refusal
 *   *:emit:<event>[:<operation>:<status>]   event delivery checkpoint
 *   notation:hold:<step>:<n>   deployment hold: inspect, now, acquire and
 *                              wait, in attempt <n> to acquire it
 *   notation:hold:emit:*       the event that the run waits for the hold
 *   notation:hold:release      the release of the deployment hold
 *   state:persist:<id>         conditional create or update of a resource
 *                              record
 *   state:persist:<id>:creating   conditional write of the "creating"
 *                              record, before a create is attempted
 *   state:persist:<id>:asking:<n>[:<q>]   conditional write of the record
 *                              that the create started from, while it waits
 *                              for an answer
 *   state:persist:<id>:creating:<n>[:<q>]   the "creating" record again,
 *                              after the answer
 *   state:persist:<id>:updating   the dependencies and fields that an
 *                              update may change, before the update
 *   state:persist:<id>:deleting   require a read if a delete leaves its record
 *   state:persist:<id>:not-deleted   no longer require it, as the delete
 *                              failed and the resource is still there
 *   state:persist:<id>:observed   the outputs that such a read found
 *   *:unfinished:*             the read of a resource whose last create or
 *                              update was not read back
 *   *:create:desired-find      lookup of changed params after the original
 *                              create's lookup reported absence
 *   state:persist:<id>:taken-over conditional write of the record of a
 *                              resource that create took over
 *   state:persist:<id>:restored   conditional write of the record that a
 *                              failed create started from or that the
 *                              replaced resource had, or removal of the
 *                              "creating" record if there is none
 *   state:persist:<id>:retired:<n>   conditional write that removes
 *                              retired instance <n> from the record
 *   state:delete:<id>          conditional removal of one
 *   state:<write>:<id>:full    a write by the nodes that decide and
 *                              update a placeholder with its full params
 *   state:persist:<id>:credential:<version>:obtain:<consumer id>[:full]
 *                              the write of a rotated version to the
 *                              record of <id>, by its obtain node for
 *                              <consumer id>
 *   state:<write>:<id>[:<stage>]:refresh:<consumer id>[:full]:<versions>
 *                              a write by a refresh node
 *   state:<write>:<id>[:<stage>]:repair:<changes>   a write by a repair
 *                              node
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
 *   *:credential:<id>:<name>:<n>:rotate   attempt <n> of an obtain node
 *                              to rotate a credential and hold its value
 *   *:taken-over:*             the decision and change that follow a
 *                              takeover
 *
 * Opening a store has no step key.
 *
 * Effect IDs are persisted in the same way. A create attempt's effect ID is
 * notation:create:<execution id>:<resource id>:<n>, with both IDs
 * URI-encoded. After question <q> of the attempt, it ends with :<q>. A create
 * that follows a takeover in the same execution adds /taken-over to the
 * execution ID of the create that took the resource over, so a create after a
 * second takeover uses <execution id>/taken-over/taken-over.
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
 *   notation/resource-state    ID format and records before upgrade
 *   notation/resource-state-v2 one record per live resource
 *   notation/deployment-hold   one hold per deployment
 *   notation/deployment-target the AWS account and region of a deployment
 */
import "./errors";
export { deploy } from "./deploy";
export { destroy } from "./destroy";
export { DEFAULT_CONCURRENCY } from "./graph";
export { ResourcesFailedError, type FailedResource } from "./graph";
export {
  DEPLOYMENT_HOLD_LEASE_DURATION,
  DEPLOYMENT_HOLD_RENEW_INTERVAL,
  DeploymentHoldLostError,
  keepDeploymentHold,
  type DeploymentHoldLease,
} from "./deployment-hold";
export { DurableStateBackend } from "./state-backend";
export {
  deploymentHolder,
  deploymentHoldStore,
  deploymentTargetStore,
  legacyResourceStore,
  resourceStateStore,
  type DeploymentHoldState,
} from "./stores";
export {
  type DurableDeployOptions,
  type DurableWorkflowOptions,
} from "./types";
export type { DurableStep } from "./sdk";
