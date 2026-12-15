import { stateless } from "@notation/resource";
import { File as Source } from "../resources/fs/file";

export const File = stateless(Source, {
  config: ["filePath"],
  async deploy(resource, context) {
    const params = await resource.getParams();
    const read = () => resource.read({ filePath: params.filePath });
    const bytes = await context.until(read);

    if (!bytes?.fileSha256) throw new Error(`Missing file: ${params.filePath}`);

    return { ...params, fileSha256: bytes.fileSha256 };
  },
});
