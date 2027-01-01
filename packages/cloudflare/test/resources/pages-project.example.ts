export const example = (prefix: string) => {
  const config = {
    ProjectName: `${prefix}-site`,
    ProductionBranch: "main",
    BuildConfig: { build_command: "npm run build", destination_dir: "dist" },
    DeploymentConfigs: {
      production: {
        compatibility_date: "2026-01-01",
        env_vars: {
          STAGE: { type: "plain_text" as const, value: "production" },
          SECRET: { type: "secret_text" as const, value: "not-a-secret" },
        },
      },
    },
  };
  return {
    config,
    drift: {
      ...config,
      ProductionBranch: "other",
      BuildConfig: { build_command: "other", destination_dir: "other" },
    },
    changed: {
      ...config,
      ProductionBranch: "release",
      BuildConfig: { build_command: "pnpm build", destination_dir: "out" },
      DeploymentConfigs: {
        production: {
          ...config.DeploymentConfigs.production,
          env_vars: {
            ...config.DeploymentConfigs.production.env_vars,
            STAGE: { type: "plain_text" as const, value: "live" },
          },
        },
      },
    },
  };
};
