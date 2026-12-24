const GROUP_MS = 600;

/**
 * Makes `element` a code editor. It draws the code with `highlight`, so the
 * code can have icons between the letters. A textarea can't show those. The
 * line numbers go in a new element before it.
 */
export function createEditor(element, { highlight, onChange }) {
  let text = "";
  let past = [];
  let future = [];
  let typedAt = 0;

  const numbers = document.createElement("div");
  numbers.className = "numbers";
  numbers.ariaHidden = "true";
  element.before(numbers);

  function render() {
    // A last line that is empty has no height without another line after it.
    element.innerHTML = `${highlight(text)}\n`;
    const count = text.split("\n").length;
    while (numbers.children.length > count) numbers.lastChild.remove();
    while (numbers.children.length < count) {
      const number = document.createElement("div");
      number.textContent = numbers.children.length + 1;
      numbers.append(number);
    }
  }

  const offsetOf = (node, offset) => {
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEnd(node, offset);
    return Math.min(before.toString().length, text.length);
  };

  function selected() {
    const selection = getSelection();
    if (!selection.rangeCount || !element.contains(selection.anchorNode)) return [0, 0];
    const range = selection.getRangeAt(0);
    return [
      offsetOf(range.startContainer, range.startOffset),
      offsetOf(range.endContainer, range.endOffset),
    ];
  }

  function placeCaret(at) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (at <= node.length) return getSelection().collapse(node, at);
      at -= node.length;
    }
  }

  function change(next, caret, before) {
    // Letters that are typed quickly are undone together.
    const typed = Math.abs(next.length - text.length) === 1 && Date.now() - typedAt < GROUP_MS;
    if (!typed) past.push({ text, caret: before });
    typedAt = Math.abs(next.length - text.length) === 1 ? Date.now() : 0;
    future = [];
    text = next;
    render();
    placeCaret(caret);
    onChange(text);
  }

  function insert(added) {
    const [start, end] = selected();
    change(text.slice(0, start) + added + text.slice(end), start + added.length, end);
  }

  function step(from, to) {
    const entry = from.pop();
    if (!entry) return;
    to.push({ text, caret: selected()[1] });
    text = entry.text;
    typedAt = 0;
    render();
    placeCaret(entry.caret);
    onChange(text);
  }

  document.addEventListener("selectionchange", () => {
    numbers.querySelector(".on")?.classList.remove("on");
    if (!element.contains(getSelection().anchorNode)) return;
    const line = text.slice(0, selected()[1]).split("\n").length;
    numbers.children[line - 1]?.classList.add("on");
  });

  let caretBefore = 0;
  element.addEventListener("beforeinput", (event) => {
    caretBefore = selected()[1];
    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
      event.preventDefault();
      event.inputType === "historyUndo" ? step(past, future) : step(future, past);
    } else if (event.inputType.startsWith("insert") && !event.isComposing) {
      event.preventDefault();
      const added = event.data ?? event.dataTransfer?.getData("text/plain") ?? "\n";
      insert(added.replaceAll("\r\n", "\n"));
    }
  });

  // The browser does the deletions, and the input of languages like Japanese.
  const readBack = () => {
    const next = element.textContent.replace(/\n$/, "");
    if (next !== text) change(next, selected()[1], caretBefore);
  };
  element.addEventListener("input", (event) => event.isComposing || readBack());
  element.addEventListener("compositionend", readBack);
  element.addEventListener("drop", (event) => event.preventDefault());

  element.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    const key = event.key.toLowerCase();
    const command = event.metaKey || event.ctrlKey;
    if (command && (key === "z" || (key === "y" && event.ctrlKey))) {
      event.preventDefault();
      key === "y" || event.shiftKey ? step(future, past) : step(past, future);
    } else if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      insert("    ");
    } else if (event.key === "Enter" && !command) {
      event.preventDefault();
      const line = text.slice(0, selected()[0]).split("\n").at(-1);
      insert(`\n${line.match(/^ */)[0]}${/[{(\[]$/.test(line) ? "    " : ""}`);
    }
  });

  return {
    get text() { return text; },
    /** Shows another text, and forgets the changes that could be undone. */
    show(next) {
      text = next;
      past = [];
      future = [];
      typedAt = 0;
      render();
    },
  };
}
