import {
  perCollection,
  StatelessSecret,
  type SecretInput,
} from "@notation/resource";
import { recordSecretValue } from "@notation/utils";
import { InfisicalSecret, type InfisicalSecretInstance } from "../resources";
import {
  createSecret,
  findSecret,
  normalisePath,
  where,
  type SecretAddress,
} from "../resources/client";

const writers = perCollection(
  "@notation/infisical/writers",
  () => new Set<string>(),
);
type Config = SecretAddress & { initialValue?: SecretInput["initialValue"] };

/** Creates a missing shared secret without replacing an existing or imported value. */
export class Secret extends StatelessSecret<InfisicalSecretInstance> {
  constructor(id: string, { config }: { config: Config }) {
    if ("value" in config) {
      throw new Error("Infisical only supports initialValue");
    }

    const { projectId, environment, path, key } = config;
    const address = { projectId, environment, path: normalisePath(path), key };
    const source = new InfisicalSecret(id, { config: address });

    super(source, {
      config,
      claim() {
        const claimed = writers();
        const location = JSON.stringify(address);

        if (claimed?.has(location)) {
          throw new Error(`Multiple writers for ${key} in ${where(address)}`);
        }

        claimed?.add(location);
      },
      async write(context, loadInput) {
        const existing = await findSecret(address, {
          expandSecretReferences: false,
        });

        if (existing) return;

        const value = await loadInput();

        if (typeof value !== "string" || !value.trim()) {
          throw new Error(
            `Expected a non-empty string for ${key} in ${where(address)}`,
          );
        }

        recordSecretValue(value);
        await context.change("create", () => createSecret(address, value));
      },
    });
  }
}
