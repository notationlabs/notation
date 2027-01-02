import {
  CognitoUserPool,
  CognitoUserPoolClient,
  type CognitoManagedLoginBranding,
} from "src/resources/cognito-identity-provider";

type Config = NonNullable<
  ConstructorParameters<typeof CognitoManagedLoginBranding>[1]
>["config"];

const logo = (ColorMode: "LIGHT" | "DARK", color: string) => ({
  Category: "FORM_LOGO" as const,
  ColorMode,
  Extension: "SVG" as const,
  Bytes: Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="${color}"/></svg>`,
  ).toString("base64"),
});

const settings = (colorSchemeMode: string) => ({
  categories: { global: { colorSchemeMode } },
});

export function example(prefix: string) {
  const pool = new CognitoUserPool("pool", { config: { PoolName: prefix } });
  const client = new CognitoUserPoolClient("client", {
    config: { UserPoolId: pool.outputRef("Id"), ClientName: prefix },
  });
  const config = {
    UserPoolId: pool.outputRef("Id"),
    ClientId: client.outputRef("ClientId"),
    Settings: settings("LIGHT"),
    Assets: [logo("LIGHT", "navy"), logo("DARK", "white")],
  } satisfies Config;
  const changed = {
    ...config,
    ManagedLoginBrandingName: prefix,
    Settings: settings("DYNAMIC"),
    Assets: [logo("LIGHT", "teal"), logo("DARK", "white")],
  } satisfies Config;
  return {
    dependencies: { pool, client },
    config,
    changed,
    drift: {
      ...changed,
      ManagedLoginBrandingName: `${prefix}-outside`,
      Settings: settings("DARK"),
      Assets: [logo("LIGHT", "red"), logo("DARK", "white")],
    } satisfies Config,
  };
}
