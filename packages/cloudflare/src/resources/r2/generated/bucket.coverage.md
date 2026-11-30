# cloudflare/r2/bucket 1.1.0

| Field                                                              | Use                                                                                                                  |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| account_id                                                         | owned by R2Bucket                                                                                                    |
| name                                                               | owned by R2Bucket                                                                                                    |
| jurisdiction                                                       | owned by R2Bucket                                                                                                    |
| location                                                           | owned by R2Bucket                                                                                                    |
| storage_class                                                      | owned by R2Bucket                                                                                                    |
| creation_date                                                      | owned by R2Bucket                                                                                                    |
| cors                                                               | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules                                                         | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].id                                                    | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].allowed                                               | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].allowed.origins                                       | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].allowed.methods                                       | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].allowed.headers                                       | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].exposeHeaders                                         | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| cors.rules[].maxAgeSeconds                                         | excluded by R2Bucket: R2Bucket doesn't set the bucket's CORS rules yet. Main doesn't either.                         |
| lifecycle                                                          | excluded by R2Bucket: R2LifecycleRule manages each rule of lifecycle.rules.                                          |
| lifecycle.rules                                                    | excluded by R2Bucket: R2LifecycleRule manages each rule of lifecycle.rules.                                          |
| lifecycle.rules[].id                                               | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].enabled                                          | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].conditions                                       | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].conditions.prefix                                | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].deleteObjectsTransition                          | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].deleteObjectsTransition.condition                | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].deleteObjectsTransition.condition.type           | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].deleteObjectsTransition.condition.maxAge         | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].deleteObjectsTransition.condition.date           | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].abortMultipartUploadsTransition                  | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].abortMultipartUploadsTransition.condition        | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].abortMultipartUploadsTransition.condition.type   | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].abortMultipartUploadsTransition.condition.maxAge | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].storageClassTransitions                          | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].storageClassTransitions[].condition              | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].storageClassTransitions[].condition.type         | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].storageClassTransitions[].condition.maxAge       | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].storageClassTransitions[].condition.date         | owned by R2LifecycleRule                                                                                             |
| lifecycle.rules[].storageClassTransitions[].storageClass           | owned by R2LifecycleRule                                                                                             |
| lock                                                               | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules                                                         | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].id                                                    | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].enabled                                               | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].prefix                                                | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].condition                                             | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].condition.type                                        | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].condition.maxAgeSeconds                               | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| lock.rules[].condition.date                                        | excluded by R2Bucket: R2Bucket doesn't set the bucket's lock rules yet. Main doesn't either.                         |
| managedDomain                                                      | owned by R2PublicAccess                                                                                              |
| managedDomain.enabled                                              | owned by R2PublicAccess                                                                                              |
| managedDomain.domain                                               | owned by R2PublicAccess                                                                                              |
| managedDomain.bucketId                                             | owned by R2PublicAccess                                                                                              |
| localUploads                                                       | excluded by R2Bucket: R2Bucket doesn't set the bucket's local uploads setting yet. Main doesn't either.              |
| localUploads.enabled                                               | excluded by R2Bucket: R2Bucket doesn't set the bucket's local uploads setting yet. Main doesn't either.              |
| sippy                                                              | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.enabled                                                      | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source                                                       | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.provider                                              | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.bucket                                                | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.region                                                | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.bucketUrl                                             | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.container                                             | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.accountName                                           | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.accessKeyId                                           | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.secretAccessKey                                       | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.clientEmail                                           | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.privateKey                                            | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.accountKey                                            | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.source.sasToken                                              | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.destination                                                  | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.destination.provider                                         | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.destination.accessKeyId                                      | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.destination.secretAccessKey                                  | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.destination.account                                          | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |
| sippy.destination.bucket                                           | excluded by R2Bucket: R2Bucket doesn't set the bucket's Sippy migration from another store yet. Main doesn't either. |

## R2Bucket

Not checked by the schema:

- name: constraint in the doc, not checked: 3 to 63 characters of a-z, 0-9 and -. The first and last characters are a letter or a digit.
- name: refuses fewer than 3 or more than 63 characters in POST /accounts/{account_id}/r2/buckets, with 10005 invalid input
- name: refuses uppercase letters, with 10005 invalid input
- name: refuses a leading or trailing hyphen in POST /accounts/{account_id}/r2/buckets, with 10005 invalid input
- name: refuses an underscore or a dot in POST /accounts/{account_id}/r2/buckets, with 10005 invalid input
- name: refuses an empty string in POST /accounts/{account_id}/r2/buckets, with 10005 invalid input
- jurisdiction: default in the doc, not applied: `default`
- jurisdiction: refuses `fedramp`, on an account without access to FedRAMP in POST /accounts/{account_id}/r2/buckets, with 10003 permission
- jurisdiction: refuses a value outside the list, a listed value in another case, such as `EU`, or `fedramp-high` in POST /accounts/{account_id}/r2/buckets, with status 400 invalid input
- jurisdiction: A call without the `cf-r2-jurisdiction` header, or with `default`, addresses only buckets in the default jurisdiction. A call on a bucket in another jurisdiction without the right header fails with status 404 and code 10006, and changes nothing. List without the header leaves out buckets in other jurisdictions.
- jurisdiction: An empty header value creates a bucket in the default jurisdiction.
- location: default in the doc, not applied: chosen by the provider (The docs say that R2 chooses the closest available region to the create request.)
- location: refuses a value that isn't in the list in any case, an empty string, or `AUTO`, with 10044 invalid input
- location: Create and get return the location in uppercase, such as `WNAM`, though the API model lists lowercase values. A program that compares the value to its input has to ignore case.
- location: Create accepts a region hint in either case. For a new name in the default jurisdiction, the stored location is the hint.
- location: The hint is best effort, not a guarantee.
- location: When a bucket is created again with the name of a deleted bucket, it gets the location of the deleted bucket. Create accepts a different hint and ignores it.
- location: In the `eu` jurisdiction create accepts a hint outside the EU, such as `wnam`, and ignores it. The bucket gets an EU location.
- location: PATCH ignores a `locationHint` in the body, and the location doesn't change.
- location values: `auto` is not in the API model. Create accepts it, and R2 chooses one of the regions. The create response and the read call return that region, not `auto`.
- storage_class: default in the doc, not applied: `Standard`
- storage_class: refuses a value outside the list, including a listed value in another case, such as `standard` in POST /accounts/{account_id}/r2/buckets, with 10040 invalid input
- storage_class: refuses a value outside the list, including a listed value in another case in PATCH /accounts/{account_id}/r2/buckets/{bucket_name}, with 10062 invalid input
- storage_class: A change applies only to objects uploaded after it. Objects keep the class they were uploaded with.
- creation_date: constraint in the doc, not checked: An ISO 8601 time in UTC with milliseconds, such as `2026-11-28T23:01:27.589Z`.
- creation_date: Create, get and list return the same value.

How the resource is made:

- Jurisdiction: required as a key, optional in the blueprint, which gives the default `default`
- not read LocationHint: Cloudflare returns the location in uppercase, and chooses one when the create has no hint, so the read differs from the param.
- LocationHint: immutable, the blueprint has no call that changes it
- StorageClass: required by the mapping, though POST /accounts/{account_id}/r2/buckets accepts a request without it
- optional, since the blueprint doesn't say whether a response always has them: CreationDate
- create step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/cors (CORS rules are set)
- create step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle (lifecycle rules are set)
- create step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lock (always; with an empty list when no lock rules are set, to remove rules left by a deleted bucket of the same name)
- create step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed (managedDomain.enabled is true)
- create step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/local-uploads (localUploads.enabled is true)
- create step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/sippy (sippy is set)
- read step not made, for fields the resource doesn't own: GET /accounts/{account_id}/r2/buckets/{bucket_name}/cors
- read step not made, for fields the resource doesn't own: GET /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle
- read step not made, for fields the resource doesn't own: GET /accounts/{account_id}/r2/buckets/{bucket_name}/lock
- read step not made, for fields the resource doesn't own: GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed
- read step not made, for fields the resource doesn't own: GET /accounts/{account_id}/r2/buckets/{bucket_name}/local-uploads
- read step not made, for fields the resource doesn't own: GET /accounts/{account_id}/r2/buckets/{bucket_name}/sippy
- update step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/cors (CORS rules change and are not empty)
- update step not made, for fields the resource doesn't own: DELETE /accounts/{account_id}/r2/buckets/{bucket_name}/cors (CORS rules are removed)
- update step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle (lifecycle rules change)
- update step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lock (lock rules change)
- update step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed (managedDomain.enabled changes)
- update step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/local-uploads (localUploads.enabled changes)
- update step not made, for fields the resource doesn't own: PUT /accounts/{account_id}/r2/buckets/{bucket_name}/sippy (sippy changes and is set)
- update step not made, for fields the resource doesn't own: DELETE /accounts/{account_id}/r2/buckets/{bucket_name}/sippy (sippy is removed)
- derived from the runtime: AccountId by accountId()

## R2LifecycleRule

Not checked by the schema:

- lifecycle.rules: default in the doc, not applied: `[{"id":"Default Multipart Abort Rule","enabled":true,"conditions":{},"abortMultipartUploadsTransition":{"condition":{"type":"Age","maxAge":604800}}}]`
- lifecycle.rules: refuses a rule without `deleteObjectsTransition`, `abortMultipartUploadsTransition` or `storageClassTransitions`, with 10061 invalid input
- lifecycle.rules: a change removes the entries that it leaves out
- lifecycle.rules: unset by PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle, which sends []
- lifecycle.rules: The read call returns the rules sorted by id, not in the order sent.
- lifecycle.rules: The read call returns each date, in `deleteObjectsTransition` and in `storageClassTransitions`, as an ISO 8601 time in UTC with milliseconds. `2031-06-15` comes back as `2031-06-15T00:00:00.000Z`, and `2031-06-15T10:30:00+02:00` as `2031-06-15T08:30:00.000Z`.
- lifecycle: There is no call that deletes the lifecycle configuration.
- lifecycle: Objects are typically removed within 24 hours of their expiry. When rules both delete and transition an object within 24 hours, the delete takes precedence.
- lifecycle.rules[].id: constraint in the doc, not checked: 1 to 255 UTF-16 code units
- lifecycle.rules[].id: refuses an empty string, with 10061 invalid input
- lifecycle.rules[].id: refuses more than 255 UTF-16 code units, with 10061 invalid input
- lifecycle.rules[].id: The read call returns each id exactly as sent. Spaces are not trimmed, and Unicode is not normalised. Ids are compared as they are: `Logs` and `logs`, `a` and `a `, and a composed and a decomposed `é` are different ids.
- lifecycle.rules[].conditions.prefix: default in the doc, not applied: left out of the read
- lifecycle.rules[].conditions.prefix: An empty prefix is accepted and stored as `{ "prefix": "" }`. The read call returns it as sent, and keeps it apart from a rule with no prefix, which comes back as `{}`.
- lifecycle.rules[].deleteObjectsTransition.condition.type: refuses a value outside the list, with 10040 invalid input
- lifecycle.rules[].deleteObjectsTransition.condition.maxAge: The PUT accepts and stores a `maxAge` of 0 or less. R2 acts on such a rule: it deletes the objects in the same delete pass as objects under a rule with a `maxAge` of 1.
- lifecycle.rules[].deleteObjectsTransition.condition.date: refuses a string that isn't a date, such as `not-a-date` or `2031-13-45`, with 10040 invalid input
- lifecycle.rules[].abortMultipartUploadsTransition.condition.type: refuses `Date`, with 10040 invalid input
- lifecycle.rules[].abortMultipartUploadsTransition.condition.maxAge: The PUT accepts and stores a `maxAge` of 0 or less. Whether R2 acts on such a rule is not known.
- lifecycle.rules[].storageClassTransitions: constraint in the doc, not checked: 0 or 1 entries
- lifecycle.rules[].storageClassTransitions: refuses two or more entries, in any order, including two identical entries, with 10040 invalid input
- lifecycle.rules[].storageClassTransitions: An object in Infrequent Access can't be moved back to Standard by a lifecycle rule.
- lifecycle.rules[].storageClassTransitions: An empty list is accepted, and the read call returns it as `[]`, not without the key.
- lifecycle.rules[].storageClassTransitions: A rule whose only transition is an empty `storageClassTransitions` list is accepted and stored, although a rule with no transition key is refused with 10061. Such a rule has no transition that acts on objects.
- lifecycle.rules[].storageClassTransitions[].condition.type: refuses a value outside the list, with 10040 invalid input
- lifecycle.rules[].storageClassTransitions[].condition.maxAge: The PUT accepts and stores a `maxAge` of 0 or less. Whether R2 acts on such a rule is not known.
- lifecycle.rules[].storageClassTransitions[].condition.date: refuses a string that isn't a date, such as `not-a-date` or `2031-13-45`, with 10040 invalid input
- lifecycle.rules[].storageClassTransitions[].storageClass: refuses `Standard`, with 10040 invalid input

How the resource is made:

- AccountId: required as a key, optional in the blueprint
- BucketName: required as a key, optional in the blueprint
- Jurisdiction: required as a key, optional in the blueprint, which gives the default `default`
- one resource per entry of lifecycle.rules, keyed by lifecycle.rules[].id, which the blueprint says no two entries share
- lifecycle.rules[].conditions is expanded and Cloudflare requires it: a request sends it even when none of its fields is set
- create, update and delete read lifecycle.rules with GetLifecycleRules, and write it back with the entry added, replaced or removed. Entries of other resources are written back as the read returned them, and a change made elsewhere between the read and the write is lost
- part of R2Bucket, which it depends on and blocks the delete of: R2Bucket created again doesn't have it
- derived from the dependency r2Bucket: AccountId from AccountId, BucketName from BucketName, Jurisdiction from Jurisdiction

## R2PublicAccess

Not checked by the schema:

- managedDomain: The r2.dev domain is rate-limited and meant for development. Custom domains are not affected by this setting.
- managedDomain.enabled: default in the doc, not applied: `false`
- managedDomain.enabled: refuses a value that isn't a boolean, with 10040 invalid input
- managedDomain.enabled: Public requests to the r2.dev domain start to succeed, or start to fail with status 401, within 60 seconds of the change.
- managedDomain.domain: constraint in the doc, not checked: `pub-<bucketId>.r2.dev`
- managedDomain.domain: Buckets in the `eu` jurisdiction have a domain of the same form.
- managedDomain.bucketId: constraint in the doc, not checked: 32 hexadecimal characters
- managedDomain.bucketId: A bucket created with the name of a deleted bucket gets a new bucketId and a new r2.dev domain.
- managedDomain.bucketId: The `bucketId` and `domain` stay the same when public access is turned off and on again.

How the resource is made:

- AccountId: required as a key, optional in the blueprint
- BucketName: required as a key, optional in the blueprint
- Jurisdiction: required as a key, optional in the blueprint, which gives the default `default`
- exists while managedDomain.enabled is true: create sets it through PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed, and delete sets the default false through PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed
- optional, since the blueprint doesn't say whether a response always has them: Domain, BucketId
- part of R2Bucket, which it depends on and blocks the delete of: R2Bucket created again doesn't have it
- derived from the dependency r2Bucket: AccountId from AccountId, BucketName from BucketName, Jurisdiction from Jurisdiction
