# Bundle cache

A code change has two tests. Does the compiler need to rebuild the artifact, and do the resulting bytes require a provider update? A source edit can force the first without changing the second.

## Native artifacts

`built_manifest` in `blood/packages/cli/build.blood` keeps the preview declaration executable in `.notation/inspect.bin`. A deployable build uses `.notation/build/infra.bin`. Running a preview cannot replace the program selected by `--no-compile`.

Even in reuse mode, the CLI runs the declaration program with the requested stage. `attach_code` reads the actual artifacts and records their hashes. It skips separate binaries for hosted Durable Objects since their code lives in the host's module file. A missing required file fails the command.

## Files and JavaScript bundles

`build_inputs` in `files.blood` hashes plain files and sends archive and bundle declarations to the TypeScript packager. Both engines use the same archive settings. Changing output timestamps on every build would make an unchanged Lambda appear to need a new version.

For a bundle, `packages/build/src/bundle/cache.ts` keeps `dist/.bundles/<id>/inputs.json`. The cache key covers the entry, target, generated module sources, options, file globs and versions of the build tools. A hit also depends on the input files and the artifact on disk. If an input changes during a build, that build cannot supply a clean inputs record for the next plan.

## Diagnose a repeated update

Compare the producer's `fileSha256` with the consumer's `CodeSha256`, then verify the file and entry paths under each project root. An archive can have the same source and a different layout. A resource can also change file paths when a project moves. Check the [replacement fields](../reference/plan-schema.md) before attributing a provider update to content.
