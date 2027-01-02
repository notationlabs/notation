/**
 * The test tags of `vitest.config.ts` and `vitest.e2e.config.ts`. A test with
 * a tag that is not defined here fails.
 */
export const tagOptions = {
  strictTags: true,
  tags: [
    {
      name: "lifecycle",
      description: "The shared resource deployment test.",
    },
    {
      name: "slow",
      description:
        "Takes minutes. Only `pok test slow` and `pok test slow e2e` run it.",
    },
    {
      name: "bench",
      description: "A benchmark. Only `pok bench` runs it.",
    },
    {
      name: "cost",
      description:
        "Uses a resource that the provider bills for outside its free tier, such as an R2 InfrequentAccess bucket. Runs only when a `--tags-filter` admits it.",
      // AWS takes up to half an hour to create or delete some databases and
      // clusters.
      timeout: 3 * 60 * 60_000,
    },
    {
      name: "paid",
      description:
        "Needs an account on the Workers Paid plan. Runs only when a `--tags-filter` admits it.",
    },
  ],
  // `--tags-filter` replaces this.
  tagsFilter: ["!slow", "!bench", "!cost", "!paid"],
};
