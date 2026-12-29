type Env = Record<string, string | undefined>;

// Variables that coding agents set in the shells that they run.
const agentVariables = [
  "AI_AGENT",
  "CLAUDECODE",
  "CODEX_SANDBOX",
  "CURSOR_AGENT",
  "GEMINI_CLI",
  "OPENCODE",
];

/**
 * Whether a person can watch the output and answer a question. It's false in
 * CI, for a coding agent, and when stdin or stdout isn't a terminal.
 */
export function isInteractive({
  stdin = process.stdin,
  stdout = process.stdout,
  env = process.env,
}: {
  stdin?: { isTTY?: boolean };
  stdout?: { isTTY?: boolean };
  env?: Env;
} = {}): boolean {
  if (!stdin.isTTY || !stdout.isTTY) return false;
  return !["CI", ...agentVariables].some((name) => isOn(env[name]));
}

function isOn(value: string | undefined): boolean {
  return Boolean(value) && value !== "false" && value !== "0";
}
