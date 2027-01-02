import { AwsError } from "@notation/blueprints-aws-ec2";

/** A client whose calls are recorded, and answered by the test. */
export function mockClient() {
  const calls: [name: string, input: any][] = [];
  const answers: Record<string, (input: any) => unknown> = {};
  const client = new Proxy(
    {},
    {
      get: (_, name: string) => async (input: unknown) => {
        calls.push([name, input]);
        return answers[name]?.(input) ?? {};
      },
    },
  );
  return {
    client,
    calls,
    answers,
    names: () => calls.map(([name]) => name),
    inputs: (name: string) =>
      calls.filter(([call]) => call === name).map(([, input]) => input),
    reset() {
      calls.length = 0;
      for (const name of Object.keys(answers)) delete answers[name];
    },
  };
}

export function awsFailure(
  message: string,
  { code = "Refused", kind, status = 400 }: Record<string, any> = {},
) {
  const details = { code, status };
  return new AwsError({
    service: "test",
    call: "Test",
    message,
    ...details,
    ...(kind && { matched: { kind, ...details } }),
  });
}

export const fails = (error: unknown) => () => {
  throw error;
};
