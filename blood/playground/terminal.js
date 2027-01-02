// What the commands print has no colors, because they don't print to a real
// terminal. The first rule that matches a line colors the part that it matches.
const COLORS = [
  [/^[→…] .*/, "dim"],
  [/^(\+|✓) \w+/, "good"],
  [/^(~|\+\/-|-\/\+) \w+/, "change"],
  [/^(-|✗) \w+/, "bad"],
  [/^ {2}(fail|return [45]\d\d) .*/, "bad"],
  [/^ {2}return/, "good"],
  [/^ {2}(read|write|send|retry|move)/, "change"],
];

function paint(text) {
  for (const [pattern, className] of COLORS) {
    const [match] = text.match(pattern) ?? [];
    if (!match) continue;
    const colored = document.createElement("span");
    colored.className = className;
    colored.textContent = match;
    return [colored, text.slice(match.length)];
  }
  return [text];
}

/**
 * Makes `element` a terminal, with the elements `.log` and `form` in it. Calls
 * `run` with each command, and shows the prompt again when it's done.
 */
export function createTerminal(element, { run }) {
  const log = element.querySelector(".log");
  const form = element.querySelector("form");
  const input = form.querySelector("textarea");
  const shown = form.querySelector(".shown");
  const past = JSON.parse(sessionStorage.past ?? "[]");
  let recalled = past.length;

  // The textarea is transparent, and `shown` has its text with a block cursor.
  function render() {
    const at = input.selectionEnd;
    const cursor = document.createElement("span");
    cursor.className = "cursor";
    cursor.textContent = input.value[at] ?? " ";
    shown.replaceChildren(input.value.slice(0, at), cursor, input.value.slice(at + 1));
  }

  function set(command) {
    input.value = command;
    render();
  }

  function print(text, className = "") {
    for (const line of text.split("\n")) {
      const row = document.createElement("div");
      row.className = className;
      row.append(...(className ? [line] : paint(line)));
      log.append(row);
    }
    element.scrollTop = element.scrollHeight;
  }

  function printCommand(command) {
    const row = document.createElement("div");
    row.append(form.querySelector(".ps1").cloneNode(true), command);
    log.append(row);
  }

  async function submit(command) {
    if (form.classList.contains("busy")) return;
    set("");
    printCommand(command);
    if (command) {
      if (past.at(-1) !== command) past.push(command);
      sessionStorage.past = JSON.stringify(past.slice(-50));
      recalled = past.length;
      form.classList.add("busy");
      input.readOnly = true;
      try {
        await run(command);
      } catch (error) {
        print(error.message, "bad");
      }
      input.readOnly = false;
      form.classList.remove("busy");
    }
    element.scrollTop = element.scrollHeight;
  }

  const clear = () => log.replaceChildren();

  const controls = {
    l: clear,
    u: () => set(""),
    c() {
      printCommand(`${input.value}^C`);
      set("");
      element.scrollTop = element.scrollHeight;
    },
  };

  input.onkeydown = (event) => {
    if (event.isComposing) return;
    const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (event.key === "Enter") {
      event.preventDefault();
      submit(input.value.trim());
    } else if (step) {
      event.preventDefault();
      recalled = Math.max(0, Math.min(past.length, recalled + step));
      set(past[recalled] ?? "");
    } else if (event.ctrlKey && !event.metaKey && Object.hasOwn(controls, event.key) && !input.readOnly) {
      // On Windows and Linux, Ctrl+C also copies.
      if (event.key === "c" && input.selectionStart !== input.selectionEnd) return;
      event.preventDefault();
      controls[event.key]();
    }
  };
  input.oninput = () => {
    if (input.value.includes("\n")) input.value = input.value.replace(/\s*\n\s*/g, " ");
    render();
  };
  document.addEventListener("selectionchange", render);
  element.addEventListener("click", () => getSelection().isCollapsed && input.focus({ preventScroll: true }));
  render();

  return { print, set, clear, focus: () => input.focus(), get text() { return input.value; } };
}
