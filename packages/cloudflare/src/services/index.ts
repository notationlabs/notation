import { fileURLToPath } from "node:url";
import { stateOrigin, type ManagedStateStore } from "@notation/core/config";
import { isCredentialRef, StatelessSecret } from "@notation/resource";
import { randomKey } from "@notation/std/generators";
import { stateCoordinator, workers } from "../stateless";

export function stateStore({
  name,
  url,
  token,
}: Pick<ManagedStateStore, "name" | "url" | "token">): ManagedStateStore {
  if (!(token instanceof StatelessSecret) && !isCredentialRef(token))
    throw new Error("stateStore requires a token");
  if (token instanceof StatelessSecret) token.assertUnclaimed();
  if (url !== undefined) stateOrigin(url);
  workers.WorkerScript.validateName(name);
  return {
    name,
    url,
    token,
    declare({ app, expect }) {
      const route = stateCoordinator("state", {
        name,
        owner: app,
        bundle: fileURLToPath(new URL("./runtime.mjs", import.meta.url)),
        service: "state-store",
        expect: expect && {
          ...expect,
          verifyOnly: !expect.enabled,
        },
        token:
          token instanceof StatelessSecret
            ? { secret: token, initialValue: randomKey({ bytes: 32 }) }
            : { secret: token },
      });
      return {
        url: route.outputRef("Url"),
        read: () => route.read(),
      };
    },
  };
}
