// A parameter group is free, and no database uses this one. `work_mem` is a
// dynamic parameter, and `max_connections` a static one.
export function example(prefix: string) {
  const config = (
    stage: string,
    Parameters: { ParameterName: string; ParameterValue: string }[],
  ) => ({
    DBClusterParameterGroupName: prefix,
    DBParameterGroupFamily: "aurora-postgresql17",
    Description: "Notation test",
    Parameters,
    Tags: { Name: prefix, stage },
  });
  const memory = (ParameterValue: string) => ({
    ParameterName: "work_mem",
    ParameterValue,
  });
  const connections = {
    ParameterName: "max_connections",
    ParameterValue: "50",
  };
  const timeout = {
    ParameterName: "idle_in_transaction_session_timeout",
    ParameterValue: "60000",
  };
  return {
    config: config("one", [memory("8192"), connections]),
    // A read without the config sorts the parameters by name.
    drift: config("outside", [timeout, memory("16384")]),
    changed: config("two", [timeout, memory("32768")]),
  };
}
