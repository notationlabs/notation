# @notation/1password

## 0.35.0

### Patch Changes

- Updated dependencies [db559b5]
  - @notation/resource@0.35.0
  - @notation/std@0.35.0
  - @notation/utils@0.35.0

## 0.34.0

### Patch Changes

- @notation/std@0.34.0
- @notation/resource@0.34.0
- @notation/utils@0.34.0

## 0.33.0

### Patch Changes

- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
- Updated dependencies [40af5eb]
  - @notation/resource@0.33.0
  - @notation/std@0.33.0
  - @notation/utils@0.33.0

## 0.32.1

### Patch Changes

- @notation/resource@0.32.1
- @notation/std@0.32.1
- @notation/utils@0.32.1

## 0.32.0

### Patch Changes

- Updated dependencies [99c1dac]
  - @notation/utils@0.32.0
  - @notation/std@0.32.0
  - @notation/resource@0.32.0

## 0.31.0

### Patch Changes

- @notation/std@0.31.0
- @notation/resource@0.31.0
- @notation/utils@0.31.0

## 0.30.0

### Patch Changes

- Updated dependencies [047890f]
- Updated dependencies [91cae50]
- Updated dependencies [91cae50]
  - @notation/resource@0.30.0
  - @notation/std@0.30.0
  - @notation/utils@0.30.0

## 0.29.0

### Minor Changes

- d657c95: A new package, `@notation/1password`, with one source, `OnePasswordSecret`. It takes an `op://` secret reference, and has one credential, `value`. It reads items with the 1Password CLI, `op`, which must be installed, and which signs in with the desktop app, a service account or a Connect server.

  - Plan and deploy fetch the items at the start, before any resource changes: the first item in one call, alone, and the others at most eight at a time. A shell with no approval shows one prompt. This covers each source that depends on no other resource and whose params are known. The other sources fetch their items in their own `read`.
  - The revision is the item's ID and version. `track: "hmac"` or `track: "scrypt"` makes it a hash of the field's value instead.
  - A reference with a query attribute, such as `?attribute=otp`, or an item name that starts with `-`, fails in the constructor.
  - The package exports `OnePasswordError` and `ItemReplacedError`.

### Patch Changes

- Updated dependencies [d657c95]
  - @notation/resource@0.29.0
  - @notation/std@0.29.0
  - @notation/utils@0.29.0
