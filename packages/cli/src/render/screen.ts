import { isInteractive } from "../environment";
import { cut, width } from "./row";

/** A group of lines that belong together, such as a row and its details. */
export type Block = {
  /** Identifies the block between draws. */
  key: string;
  lines: string[];
  /** Whether the lines won't change any more. */
  done: boolean;
};

export type Screen = {
  /** Whether the screen can update lines that it has printed. */
  readonly live: boolean;
  /** The width to wrap text at. Infinity when stdout isn't a terminal. */
  readonly columns: number;
  /** Prints lines that stay on the screen, above the live area. */
  print(...lines: string[]): void;
  /**
   * Draws the live area, with `status` as its last line. Does nothing when
   * the screen isn't live.
   */
  draw(blocks: Block[], status?: string): void;
  /**
   * Replaces the live area with `blocks` and then `lines`, which stay on the
   * screen. A plain screen prints only `lines`, because it has printed each
   * block when it was done.
   */
  finish(blocks: Block[], ...lines: string[]): void;
  /**
   * Clears the live area for a prompt, which writes its text with `write`. A
   * live screen shows other output only after `resume`.
   */
  pause(): { write: (text: string) => void; resume: () => void };
  /** Leaves the last draw on the screen and restores the terminal. */
  close(): void;
};

type Output = Pick<NodeJS.WriteStream, "write" | "columns" | "rows">;

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
const endingSignals = ["SIGINT", "SIGTERM"] as const;

/** A live screen for a person at a terminal, or else a plain one. */
export function openScreen(): Screen {
  return isInteractive() ? liveScreen() : plainScreen();
}

/** A screen for CI, pipes and agents. It only prints lines that stay. */
export function plainScreen(output: Output = process.stdout): Screen {
  const print = (...lines: string[]) => {
    for (const line of lines) output.write(`${line}\n`);
  };
  return {
    live: false,
    columns: output.columns || Infinity,
    print,
    draw: () => {},
    pause: () => ({ write: (text) => output.write(text), resume: () => {} }),
    finish: (_blocks, ...lines) => print(...lines),
    close: () => {},
  };
}

/**
 * A screen for a terminal. The live area is always at the bottom. While it's
 * open, everything that the process prints goes above the live area, such as
 * a warning from a library.
 */
export function liveScreen(output: Output = process.stdout): Screen {
  const write = output.write.bind(output) as (text: string) => boolean;
  const columns = () => output.columns || 80;
  const rows = () => output.rows || 24;
  // The lines of the live area on the screen now.
  let shown: string[] = [];
  let last: { blocks: Block[]; status?: string } | undefined;
  // Finished blocks that were printed because the live area got too tall.
  const printed = new Set<string>();
  let open = true;
  let paused = false;
  // The lines that were printed during a pause. `resume` writes them.
  const held: string[] = [];

  const restoreStreams = capture((text) => print(...text.split("\n")));
  const onExit = () => write(SHOW_CURSOR);
  process.once("exit", onExit);
  // A signal without another handler ends the process, and then there is no
  // exit event.
  const onSignal = (signal: NodeJS.Signals) => {
    if (process.listenerCount(signal) > 1) return;
    close();
    process.kill(process.pid, signal);
  };
  for (const signal of endingSignals) process.on(signal, onSignal);
  write(HIDE_CURSOR);

  /** The rows on the screen that `lines` take, as a resize can wrap them. */
  const height = (lines: string[]) =>
    lines.reduce(
      (sum, line) => sum + Math.max(1, Math.ceil(width(line) / columns())),
      0,
    );

  /** Clears the live area from line `from`, and leaves the cursor there. */
  function eraseFrom(from: number): string {
    const rowsUp = height(shown.slice(from)) - 1;
    if (from >= shown.length) return "";
    return `${rowsUp > 0 ? `\x1b[${rowsUp}A` : ""}\r\x1b[J`;
  }

  function replace(lines: string[]) {
    let same = 0;
    while (
      same < shown.length &&
      same < lines.length &&
      shown[same] === lines[same]
    ) {
      same++;
    }
    if (same === shown.length && same === lines.length) return;
    // The cursor is at the end of the last line that is shown.
    const erase = eraseFrom(same);
    const added = lines.slice(same).join("\r\n");
    const breakLine = !erase && shown.length > 0 && added ? "\r\n" : "";
    // Without `added`, the cursor would stay on an empty line below the area.
    const stepBack = erase && !added && same > 0 ? "\x1b[1A\x1b[999C" : "";
    write(erase + breakLine + added + stepBack);
    shown = lines;
  }

  function print(...lines: string[]) {
    if (paused) {
      held.push(...lines);
      return;
    }
    const area = shown;
    replace([]);
    write(lines.map((line) => `${line}\r\n`).join(""));
    replace(area);
  }

  function draw(blocks: Block[], status?: string) {
    if (!open) return;
    last = { blocks, status };
    if (paused) return;
    const footer = status === undefined ? [] : [status];
    // One row stays free, so that the terminal doesn't scroll.
    const room = rows() - 1 - footer.length - 1;
    let visible = blocks.filter(({ key }) => !printed.has(key));
    if (lineCount(visible) > room) {
      const finished = visible.filter(({ done }) => done);
      if (finished.length > 0) {
        print(...finished.flatMap(({ lines }) => lines));
        for (const { key } of finished) printed.add(key);
        visible = visible.filter(({ done }) => !done);
      }
    }
    const body: string[] = [];
    let hidden = 0;
    for (const { lines } of visible) {
      if (hidden > 0 || body.length + lines.length > room - 1) hidden++;
      else body.push(...lines);
    }
    if (hidden > 0) body.push(`  and ${hidden} more`);
    replace(
      [
        ...body,
        ...(body.length > 0 && footer.length > 0 ? [""] : []),
        ...footer,
      ].map((line) => cut(line, columns())),
    );
  }

  const onResize = () => last && draw(last.blocks, last.status);
  process.stdout.on("resize", onResize);

  function resume() {
    if (!paused) return;
    paused = false;
    write(HIDE_CURSOR);
    print(...held.splice(0));
    if (last) draw(last.blocks, last.status);
  }

  function close() {
    if (!open) return;
    resume();
    open = false;
    if (shown.length > 0) write("\r\n");
    shown = [];
    restoreStreams();
    process.stdout.off("resize", onResize);
    process.off("exit", onExit);
    for (const signal of endingSignals) process.off(signal, onSignal);
    write(SHOW_CURSOR);
  }

  return {
    live: true,
    get columns() {
      return columns();
    },
    print,
    draw,
    pause() {
      replace([]);
      paused = true;
      write(SHOW_CURSOR);
      return { write, resume };
    },
    finish(blocks, ...lines) {
      resume();
      const body = blocks
        .filter(({ key }) => !printed.has(key))
        .flatMap((block) => block.lines);
      replace([]);
      write([...body, ...lines].map((line) => `${line}\r\n`).join(""));
      close();
    },
    close,
  };
}

function lineCount(blocks: Block[]): number {
  return blocks.reduce((sum, { lines }) => sum + lines.length, 0);
}

/** Passes what the process writes to stdout and stderr to `print`, by line. */
function capture(print: (text: string) => void): () => void {
  const streams = [process.stdout, process.stderr].map((stream) => {
    const original = stream.write;
    let pending = "";
    stream.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
      pending += typeof chunk === "string" ? chunk : Buffer.from(chunk);
      const end = pending.lastIndexOf("\n");
      if (end >= 0) {
        const text = pending.slice(0, end);
        pending = pending.slice(end + 1);
        print(text);
      }
      const done = args.find((arg) => typeof arg === "function");
      if (done) process.nextTick(done as () => void);
      return true;
    }) as typeof stream.write;
    return () => {
      stream.write = original;
      if (pending) stream.write(pending);
    };
  });
  return () => streams.forEach((restore) => restore());
}
