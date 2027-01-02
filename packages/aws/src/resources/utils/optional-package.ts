import { peerDependencies } from "../../../package.json";

/**
 * Loads a module of an optional service's blueprint package. If the package
 * isn't installed, the error says how to install it. A static import can't do
 * that, because it fails before any code runs. Pass the folder if its name isn't
 * the service's.
 */
export async function optionalPackage<T>(
  service: string,
  load: () => Promise<T>,
  folder = service,
): Promise<T> {
  try {
    return await load();
  } catch (error) {
    const name = `@notation/blueprints-aws-${service}`;
    if (!isMissing(error, name)) throw error;
    const ranges: Record<string, string> = peerDependencies;
    throw new Error(
      `@notation/aws/resources/${folder} needs the package ${name}, which isn't installed. Add it to your project: npm install "${name}@${ranges[name]}"`,
      { cause: error },
    );
  }
}

// The package can be installed without one of its own dependencies. That error
// names the dependency, so it is left as it is.
function isMissing(error: unknown, name: string): boolean {
  const { code, message } = error as { code?: string; message?: string };
  return (
    code === "ERR_MODULE_NOT_FOUND" &&
    new RegExp(`Cannot find (package|module) '${name}['/]`).test(message ?? "")
  );
}
