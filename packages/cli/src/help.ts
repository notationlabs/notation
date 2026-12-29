import type { Command, Help, Option } from "commander";
import { createCommand } from "./package-manager";
import { styler, type Style } from "./style";

export const recoveryOptions = "Recovery options:";
const commandLevelOptions = "Command-level options:";
const commandLevelFlags = ["--stage", "--config", "--help"];

const examples: Record<string, string[]> = {
  notation: ["notation plan --stage prod", "notation deploy --stage prod"],
  compile: ["notation compile"],
  dashboard: ["notation dashboard --stage prod"],
  deploy: ["notation deploy --stage prod"],
  destroy: ["notation destroy --stage dev"],
  graph: ["notation graph --stage prod"],
  plan: ["notation plan --stage prod", "notation plan --json"],
  state: ["notation state deploy"],
  status: ["notation status --stage prod", "notation status --json"],
  viz: ["notation viz"],
  watch: ["notation watch --stage dev"],
};

const MAX_TERM_WIDTH = 24;

type Row = [term: string, description: string];

// In the order that people need them. A command that isn't listed is hidden.
const commandGroups = {
  "Commands:": ["plan", "deploy", "watch", "status", "destroy"],
  "Other commands:": ["compile", "dashboard", "state", "viz"],
};

/** Formats the help of the program, or of one of its commands. */
export function formatHelp(command: Command, helper: Help): string {
  const style = styler(process.stdout);
  const sections = [
    section(style, "Usage:", [`  ${helper.commandUsage(command)}`]),
    ...commandSections(command, helper, style),
    ...optionSections(command, helper, style),
  ];
  const lines = examples[command.name()];
  if (lines) sections.push(commandList(style, "Examples:", lines));
  if (!command.parent) {
    sections.push(
      commandList(style, "New project:", [createCommand()]),
      section(style, "Docs:", [
        `  Humans: ${style("cyan", "https://notation.dev")}`,
        `  Agents: ${style("cyan", "https://notation.dev/llms.txt")}`,
      ]),
    );
  }
  // The description of the program would only repeat what the list shows.
  const description = command.parent ? [command.description()] : [];
  return `${[...description, ...sections].join("\n\n")}\n`;
}

function commandSections(command: Command, helper: Help, style: Style) {
  const visible = helper.visibleCommands(command);
  const rows = (names: string[]) =>
    names
      .map((name) => visible.find((child) => child.name() === name))
      .filter((child) => child !== undefined)
      .map((child): Row => [
        child.name(),
        child.summary() || child.description(),
      ]);
  const groups = command.parent
    ? { "Commands:": visible.map((child) => child.name()) }
    : commandGroups;
  const tables = Object.entries(groups)
    .map(([heading, names]) => ({ heading, rows: rows(names) }))
    .filter(({ rows }) => rows.length > 0);
  const width = widest(tables.flatMap(({ rows }) => rows));
  return tables.map(({ heading, rows }) => table(style, heading, rows, width));
}

function optionSections(command: Command, helper: Help, style: Style) {
  const own: Row[] = [];
  const recovery: Row[] = [];
  const shared: Row[] = [];
  // The program has no stage of its own. Its help lists the options that
  // every command accepts, which are those of its first command.
  const options = command.parent
    ? helper.visibleOptions(command)
    : [
        ...helper.visibleOptions(command),
        ...helper.visibleOptions(command.commands[0]!).filter(isCommandLevel),
      ];
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.flags)) continue;
    seen.add(option.flags);
    const row: Row = [option.flags, option.description];
    if (isCommandLevel(option)) shared.push(row);
    else if (option.helpGroupHeading === recoveryOptions) recovery.push(row);
    else own.push(row);
  }
  shared.sort(([a], [b]) => sharedPosition(a) - sharedPosition(b));
  const width = widest([...own, ...recovery, ...shared]);
  return [
    ...(own.length > 0 ? [table(style, "Options:", own, width)] : []),
    ...(recovery.length > 0
      ? [table(style, recoveryOptions, recovery, width)]
      : []),
    ...(shared.length > 0
      ? [table(style, commandLevelOptions, shared, width)]
      : []),
  ];
}

/** The position of an option that every command accepts, from its flags. */
function sharedPosition(flags: string): number {
  return commandLevelFlags.findIndex((flag) => flags.includes(flag));
}

function isCommandLevel(option: Option): boolean {
  return commandLevelFlags.includes(option.long ?? "");
}

/** The width of the column of terms. A longer term gets a line of its own. */
function widest(rows: Row[]): number {
  const lengths = rows.map(([term]) => term.length);
  return Math.max(0, ...lengths.filter((length) => length <= MAX_TERM_WIDTH));
}

function section(style: Style, heading: string, lines: string[]): string {
  return [style("bold", heading), ...lines].join("\n");
}

function commandList(style: Style, heading: string, commands: string[]) {
  return section(
    style,
    heading,
    commands.map((command) => `  ${style("cyan", command)}`),
  );
}

function table(style: Style, heading: string, rows: Row[], width: number) {
  return section(
    style,
    heading,
    rows.map(([term, text]) => {
      const separator =
        term.length > width ? `\n${" ".repeat(width + 4)}` : "  ";
      return `  ${style(["cyan", "bold"], term.padEnd(width))}${separator}${text}`;
    }),
  );
}
