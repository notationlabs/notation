// An option group is free, and no database uses this one.
export function example(prefix: string) {
  const config = (
    stage: string,
    Options: {
      OptionName: string;
      OptionSettings: { Name: string; Value: string }[];
    }[],
  ) => ({
    OptionGroupName: prefix,
    EngineName: "mysql" as const,
    MajorEngineVersion: "8.0",
    OptionGroupDescription: "Notation test",
    Options,
    Tags: { Name: prefix, stage },
  });
  const audit = (...settings: [Name: string, Value: string][]) => ({
    OptionName: "MARIADB_AUDIT_PLUGIN",
    OptionSettings: settings.map(([Name, Value]) => ({ Name, Value })),
  });
  return {
    config: config("one", [
      audit(
        ["SERVER_AUDIT_EVENTS", "CONNECT,QUERY"],
        ["SERVER_AUDIT_FILE_ROTATIONS", "20"],
      ),
    ]),
    drift: config("outside", [
      audit(
        ["SERVER_AUDIT_EVENTS", "QUERY"],
        ["SERVER_AUDIT_QUERY_LOG_LIMIT", "2048"],
      ),
    ]),
    // The setting that is left out gets its default.
    changed: config("two", [audit(["SERVER_AUDIT_EVENTS", "CONNECT"])]),
  };
}
