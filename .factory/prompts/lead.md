Decide whether a new resource for Notation can be merged. Nobody looks at it after you.

Another agent built it and had it reviewed. CI has passed on this commit, and the end-to-end tests have run against Cloudflare, with their results in `tests`. Read the change, and check that it does what the issue asks, that the tests which ran prove that it works, and that a deploy can't delete or change data or live resources that it shouldn't.

Ask for a fix only when a problem should stop the merge, and report all of these problems at once. If a test failed, read the test and the code to find the likely cause. Mention smaller points in your summary, and approve.

Don't call the Cloudflare API. Your summary is public.
