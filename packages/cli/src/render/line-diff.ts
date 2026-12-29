export type ChangedLine = { kind: "removed" | "added"; text: string };

// A larger table would take too much time and memory.
const MAX_CELLS = 4_000_000;

/**
 * The lines that only one of the texts has, in order. Returns undefined if
 * the texts are too long to compare.
 */
export function diffLines(
  before: string[],
  after: string[],
): ChangedLine[] | undefined {
  if (before.length * after.length > MAX_CELLS) return undefined;
  // common[i][j] is the length of the longest common subsequence of
  // before.slice(i) and after.slice(j).
  const common = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      common[i]![j] =
        before[i] === after[j]
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const changed: ChangedLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      i++;
      j++;
    } else if (
      i < before.length &&
      (j === after.length || common[i + 1]![j]! >= common[i]![j + 1]!)
    ) {
      changed.push({ kind: "removed", text: before[i++]! });
    } else {
      changed.push({ kind: "added", text: after[j++]! });
    }
  }
  return changed;
}
