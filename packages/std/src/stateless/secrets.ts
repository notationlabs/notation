import {
  StatelessSecret,
  perCollection,
  type SecretInput,
} from "@notation/resource";
import { fromProjectRoot } from "@notation/core/paths";
import {
  Dotenv as Source,
  type DotenvInstance,
  type DotenvSchema,
} from "../resources/sources/dotenv";
import { writeDotenv } from "./dotenv-file";

const writers = perCollection(
  "@notation/std/dotenv-writers",
  () => new Set<string>(),
);

function claim({ path, key }: DotenvSchema["Params"]) {
  const address = JSON.stringify([fromProjectRoot(path), key]);
  const claimed = writers();

  if (claimed?.has(address)) {
    throw new Error(`Multiple writers for ${key} in ${path}`);
  }

  claimed?.add(address);
}

export class Dotenv extends StatelessSecret<DotenvInstance> {
  constructor(
    id: string,
    { config }: { config: DotenvSchema["Params"] & SecretInput },
  ) {
    const { value, initialValue, ...location } = config;
    const source = new Source(id, { config: location });

    super(source, {
      config,
      claim: () => claim(location),
      write: (context, loadInput) =>
        writeDotenv(location, value !== undefined, loadInput, context),
    });
  }
}
