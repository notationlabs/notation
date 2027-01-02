import { LambdaAlias } from "src/resources/lambda";
import { lambdaFunction } from "../lambda-function";

export const example = (prefix: string) => {
  const { fn } = lambdaFunction(prefix);
  const alias = new LambdaAlias("alias", {
    config: {
      FunctionName: fn.outputRef("FunctionName"),
      Name: "live",
      FunctionVersion: "$LATEST",
    },
  });
  const fixed = {
    FunctionName: alias.outputRef("FunctionName"),
    Qualifier: alias.outputRef("Name"),
    // Nobody else can call the URL. Never use NONE here.
    AuthType: "AWS_IAM" as const,
  };
  return {
    config: {
      ...fixed,
      Cors: {
        AllowCredentials: false,
        AllowHeaders: ["x-second", "content-type"],
        AllowMethods: ["POST", "GET"],
        AllowOrigins: ["https://b.example.com", "https://a.example.com"],
        ExposeHeaders: ["x-request-id"],
        MaxAge: 0,
      },
    },
    changed: {
      ...fixed,
      Cors: { AllowOrigins: ["https://a.example.com"], MaxAge: 60 },
      InvokeMode: "RESPONSE_STREAM" as const,
    },
    drift: {
      ...fixed,
      Cors: { AllowOrigins: ["https://c.example.com"], AllowMethods: ["*"] },
      InvokeMode: "BUFFERED" as const,
    },
  };
};
