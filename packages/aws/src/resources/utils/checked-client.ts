import { createRequire } from "node:module";
import { beforeChange, changeSignal } from "@notation/resource";
import { region } from "src/resources/config";
import { verifiedCredentials } from "../context";
import { matchByCode } from "./match-by-code";

// Constructing an SDK client reads the AWS config files and environment, so
// each client is constructed on the first call and reused after that. Then
// importing a module that uses a client has no side effects.
function lazy<T>(create: () => T): () => T {
  let client: T | undefined;
  return () => (client ??= create());
}

const READ = /^(get|head|list|describe)/;

/** Makes every failed call of a client say what its error means. */
function explainErrors<T extends object>(client: T, service: string): T {
  for (const [name, method] of Object.entries(client)) {
    if (typeof method !== "function") continue;
    const explained = new Proxy(method, {
      async apply(target, self, args) {
        try {
          return await Reflect.apply(target, self, args);
        } catch (error) {
          matchByCode(service, error);
          throw error;
        }
      },
    });
    Object.assign(client, { [name]: explained });
  }
  return client;
}

// Stop a lost run before the SDK starts resolving credentials.
function guardMethods<T extends object>(client: T, strict: boolean): T {
  for (const [name, method] of Object.entries(client)) {
    if (READ.test(name)) continue;
    // A proxy, because `matchError` reads a property of the method.
    const change = new Proxy(method, {
      async apply(target, self, args) {
        await beforeChange();
        if (!strict) {
          const signal = changeSignal();
          if (signal) {
            const options = args[1];
            const caller = options?.abortSignal;
            args[1] = {
              ...options,
              abortSignal: caller ? AbortSignal.any([caller, signal]) : signal,
            };
          }
        }
        return Reflect.apply(target, self, args);
      },
    });
    Object.assign(client, { [name]: change });
  }
  return client;
}

// Blueprints owns the SDK client. Only its abortSignal is public. In
// SDK versions that use Smithy's Node transport we can also check each
// attempt after signing, even if the process slept during a retry delay.
export function checked<T extends object>(
  service: string,
  create: () => T,
): () => T {
  return lazy(() => {
    const restore = interceptTransport(service);
    let client: T;
    let strict: boolean;
    try {
      client = create();
    } finally {
      strict = restore?.() ?? false;
    }
    return guardMethods(explainErrors(client, service), strict);
  });
}

// Each service can have its own copy of Smithy. Install the hook only
// during synchronous construction. A bundled SDK can skip this factory.
function interceptTransport(service: string): (() => boolean) | undefined {
  try {
    const name = `@notation/blueprints-aws-${service}`;
    const blueprint = createRequire(import.meta.resolve(name));
    // The SDK can have another name, such as client-route-53 for route53.
    const { dependencies } = blueprint(`${name}/package.json`);
    const client = Object.keys(dependencies).find((dependency) =>
      dependency.startsWith("@aws-sdk/client-"),
    );
    const sdk = createRequire(blueprint.resolve(client!));
    const { NodeHttpHandler } = sdk(
      "@smithy/node-http-handler",
    ) as typeof import("@smithy/node-http-handler");
    const original = NodeHttpHandler.create;
    if (typeof original !== "function") return;
    let installed = false;
    NodeHttpHandler.create = function (...args) {
      const handler = original.apply(this, args);
      try {
        const send = handler.handle.bind(handler);
        handler.handle = async (request, options) => {
          // AWS also uses POST for some reads.
          if (request.method !== "GET" && request.method !== "HEAD") {
            await beforeChange();
          }
          return send(request, options);
        };
        installed = true;
      } catch {
        // A read-only handler still supports the public abort signal.
      }
      return handler;
    };
    return () => {
      NodeHttpHandler.create = original;
      return installed;
    };
  } catch {
    // The SDK can move the handler or stop exporting it.
    return undefined;
  }
}

/** The options of each client, which stay in the account and the region of the run. */
export const options = (): {
  region: string;
  credentials: typeof verifiedCredentials;
} => ({
  region: region(),
  credentials: () => verifiedCredentials(),
});
