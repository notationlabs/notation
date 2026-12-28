import { parseEnv } from "node:util";

const cases = new Set();
let seed = 48151;
function pick(items) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return items[Math.floor((seed / 2 ** 32) * items.length)];
}

function assignment() {
  const key = pick([
    "A",
    "B2",
    "C.D",
    "foo-bar",
    "_",
    "1",
    "π",
    "two words",
    "",
    "# comment",
    "A",
  ]);
  const prefix = pick([
    "",
    " ",
    "export ",
    "export\t",
    "export   ",
    "\t",
    "\uFEFF",
    "  export ",
  ]);
  const separator = pick(["=", " = ", "=\t", "\t= ", "=", "=", ": "]);
  const quote = pick(["", "'", '"', "`", "", '"', "'"]);
  const body = Array.from({ length: 1 + pick([0, 1, 2, 3]) }, () =>
    pick([
      "",
      "☕",
      "abc",
      "#",
      "=",
      " ",
      "\n",
      "\\n",
      "\\r",
      "\\",
      "\t",
      "\r",
      "'",
      '"',
      "`",
      " # x",
      "$A",
    ]),
  ).join("");
  return (
    prefix +
    key +
    separator +
    quote +
    body +
    pick([quote, quote, "", quote]) +
    pick(["", " # tail", "\t", "end", ""])
  );
}

while (cases.size < 20480) {
  if (cases.size === 4096) seed = 907513;
  cases.add(
    Array.from({ length: pick([1, 2, 3, 4, 5]) }, assignment).join(
      pick(["\r\n", "\n", "\n\n"]),
    ) + pick(["", "\n", "\r\nB=ok"]),
  );
}
process.stdout.write(
  JSON.stringify(
    Array.from(cases, (text) => ({ text, fields: parseEnv(text) })),
  ),
);
