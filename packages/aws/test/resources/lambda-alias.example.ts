import { LambdaVersion } from "src/resources/lambda";
import { lambdaFunction } from "../lambda-function";

export const example = (prefix: string) => {
  const { fn } = lambdaFunction(prefix);
  const FunctionName = fn.outputRef("FunctionName");
  const version = new LambdaVersion("version", { config: { FunctionName } });
  const fixed = { FunctionName, Name: "live" };
  return {
    config: { ...fixed, FunctionVersion: "$LATEST", Description: "one" },
    changed: { ...fixed, FunctionVersion: version.outputRef("Version") },
    drift: {
      ...fixed,
      FunctionVersion: "$LATEST",
      Description: "Changed outside",
    },
  };
};
