import {
  perCollection,
  StatelessSecret,
  type SecretInput,
} from "@notation/resource";
import { recordSecretValue } from "@notation/utils";
import { fetchEntry } from "../items";
import { OnePasswordError, opCreateCredential } from "../op";
import { parseReference } from "../reference";
import {
  OnePasswordSecret,
  type OnePasswordSecretInstance,
} from "../resources";

const writers = perCollection(
  "@notation/1password/writers",
  () => new Set<string>(),
);

type Config = {
  vault: string;
  title: string;
  initialValue?: SecretInput["initialValue"];
};

/** Creates a missing API Credential item. Never edits an existing item. */
export class ApiCredential extends StatelessSecret<OnePasswordSecretInstance> {
  constructor(id: string, { config }: { config: Config }) {
    const { vault, title } = config;

    if ("value" in config) {
      throw new Error("ApiCredential only supports initialValue");
    }

    for (const part of [vault, title]) {
      if (typeof part !== "string" || !part.trim() || /[/?\r\n]/.test(part)) {
        throw new Error(
          "Expected a vault and title without /, ? or line breaks",
        );
      }
    }

    const reference = parseReference(`op://${vault}/${title}/credential`);
    const source = new OnePasswordSecret(id, {
      config: { reference: reference.text },
    });

    super(source, {
      config,
      claim() {
        const claimed = writers();

        if (claimed?.has(reference.text)) {
          throw new Error(`Multiple writers for ${reference.text}`);
        }

        claimed?.add(reference.text);
      },
      async write(context, loadInput) {
        try {
          await fetchEntry(reference);
          return;
        } catch (error) {
          if (
            !(error instanceof OnePasswordError) ||
            error.exitCode !== 1 ||
            !error.stderr.includes(`"${title}" isn't an item in the `)
          ) {
            throw error;
          }
        }

        const value = await loadInput();

        if (typeof value !== "string" || !value.trim()) {
          throw new Error(`Expected a non-empty string for ${reference.text}`);
        }

        recordSecretValue(value);
        await context.change("create", async () => {
          await opCreateCredential(vault, title, value);
          const saved = await fetchEntry(reference);

          if (saved.value !== value) {
            throw new Error(
              `Could not verify ${reference.text} after creation`,
            );
          }
        });
      },
    });
  }
}
