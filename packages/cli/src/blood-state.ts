import {
  projectProvider,
  setConfigFile,
  stateOrigin,
  type ManagedStateStore,
  type RemoteStateStore,
} from "@notation/core";
import { isCredentialRef } from "@notation/resource";
import { secrets, sources } from "@notation/std/stateless";

type Dotenv = { path: string; key: string };
type Address = {
  projectId: string;
  environment: string;
  path: string;
  key: string;
};
type Destination =
  | { Dotenv: Dotenv }
  | { ApiCredential: { vault: string; title: string } }
  | { Infisical: { 0: Address } };

// Blood's Json derive numbers the fields of positional enum variants.
type StateToken =
  | { Env: { 0: string } }
  | { Dotenv: Dotenv }
  | { OnePassword: { 0: string } }
  | { Infisical: { 0: Address } }
  | { Generate: { 0: Destination } };

export type BloodState = {
  name: string;
  url: string;
  token: StateToken;
};

async function stateCredential(
  ref: StateToken,
): Promise<ManagedStateStore["token"]> {
  const id = "state-token";
  if ("Env" in ref) {
    return new sources.Env(id, { config: { key: ref.Env[0] } }).credentials
      .value;
  }
  if ("Dotenv" in ref) {
    return new sources.Dotenv(id, { config: ref.Dotenv }).credentials.value;
  }
  if ("OnePassword" in ref) {
    const { sources } = await projectProvider("@notation/1password/stateless");
    return new sources.Field(id, { config: { reference: ref.OnePassword[0] } })
      .credentials.value;
  }
  if ("Infisical" in ref) {
    const { sources } = await projectProvider("@notation/infisical/stateless");
    return new sources.Secret(id, { config: ref.Infisical[0] }).credentials
      .value;
  }
  if ("Generate" in ref) {
    const to = ref.Generate[0];
    if ("Dotenv" in to) {
      return new secrets.Dotenv(id, { config: to.Dotenv });
    }
    if ("ApiCredential" in to) {
      const { secrets } = await projectProvider(
        "@notation/1password/stateless",
      );
      return new secrets.ApiCredential(id, { config: to.ApiCredential });
    }
    if ("Infisical" in to) {
      const { secrets } = await projectProvider(
        "@notation/infisical/stateless",
      );
      return new secrets.Secret(id, { config: to.Infisical[0] });
    }
  }
  throw new Error("Unknown state token source");
}

export async function bloodState(state: BloodState): Promise<RemoteStateStore> {
  setConfigFile("package.blood");
  const { name, url } = state;
  const token = await stateCredential(state.token);
  if (name) {
    const { stateStore } = await projectProvider(
      "@notation/cloudflare/services",
    );
    return stateStore({ name, url: url ? stateOrigin(url) : undefined, token });
  }
  if (!isCredentialRef(token)) {
    throw new Error("Only a managed store can create the state token");
  }
  return { url: stateOrigin(url), token };
}
