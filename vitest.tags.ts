/**
 * The test tags of `vitest.config.ts` and `vitest.e2e.config.ts`. A test with
 * a tag that is not defined here fails.
 */
export const tagOptions = {
  strictTags: true,
  tags: [
    {
      name: "slow",
      description:
        "Takes minutes. Only `pok test slow` and `pok test slow e2e` run it.",
    },
    {
      name: "bench",
      description: "A benchmark. Only `pok bench` runs it.",
    },
  ],
  // `--tags-filter slow` replaces this.
  tagsFilter: ["!slow", "!bench"],
};
