Decide whether the end-to-end tests prove that a new resource for Notation works. Read `.factory/prompts/shared.md` first.

The tests that the change adds or edits have already run against Cloudflare, and `tests` has their results. Compare what they check with step 5 of "Implementing a blueprint" in `skills/implementing-a-blueprint/SKILL.md`. A test that passes without checking the behaviour it names is a problem.

If a test failed, run it again to find out why, so that your finding tells the builder what to fix. You have the same Cloudflare credentials as the tests. If "setup and cleanup" failed, look for resources that the run left behind. Their names start with `ne2e-`. Name them in your summary, but don't delete them, because another run may be using them.
