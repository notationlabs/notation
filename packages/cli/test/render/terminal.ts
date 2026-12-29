/** The part of a terminal that the live screen uses, with its scrollback. */
export class Terminal {
  readonly output: NodeJS.WriteStream;
  #screen: string[][] = [[]];
  #row = 0;
  #column = 0;

  constructor(readonly size: { columns: number; rows: number }) {
    this.output = {
      ...size,
      write: (text: string) => {
        this.#write(text);
        return true;
      },
    } as unknown as NodeJS.WriteStream;
  }

  /** The lines of the screen and the scrollback, without empty ends. */
  lines(): string[] {
    const lines = this.#screen.map((line) => line.join("").trimEnd());
    while (lines.at(-1) === "") lines.pop();
    return lines;
  }

  #write(text: string) {
    const tokens = text.match(/\x1b\[[0-9;?]*[A-Za-z]|[^]/gu) ?? [];
    for (const token of tokens) {
      const code = token.match(/^\x1b\[([0-9;?]*)([A-Za-z])$/);
      if (code) this.#control(code[2]!, Number(code[1]) || 1);
      else if (token === "\r") this.#column = 0;
      else if (token === "\n") this.#newLine();
      else {
        if (this.#column >= this.size.columns) {
          this.#newLine();
          this.#column = 0;
        }
        const line = this.#screen[this.#row]!;
        while (line.length < this.#column) line.push(" ");
        line[this.#column++] = token;
      }
    }
  }

  #newLine() {
    this.#row++;
    if (this.#row === this.#screen.length) this.#screen.push([]);
  }

  #control(name: string, count: number) {
    if (name === "A") {
      // The cursor can't go above the part of the screen that is visible.
      const top = Math.max(0, this.#screen.length - this.size.rows);
      this.#row = Math.max(top, this.#row - count);
    }
    if (name === "C") {
      this.#column = Math.min(this.size.columns - 1, this.#column + count);
    }
    if (name === "J") {
      this.#screen.length = this.#row + 1;
      this.#screen[this.#row]!.length = this.#column;
    }
  }
}
