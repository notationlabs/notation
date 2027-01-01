---
"@notation/cloudflare": minor
---

Add `digitalExperience.DigitalExperienceTest` and `digitalExperience.DigitalExperienceRule` to `@notation/cloudflare/resources`. They manage the tests that devices with the Cloudflare One Client run, and the users and devices that run them. They are untested, so deploy refuses to replace them. A Blood app declares the same resources with `notation.cloudflare.digital_experience_test` and `notation.cloudflare.digital_experience_rule`. The API token needs the Cloudflare DEX Write permission.
