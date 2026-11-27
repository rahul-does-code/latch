import { test } from "node:test";
import assert from "node:assert/strict";
import { terminalText } from "./terminal-text.ts";

const buffer = (rows: [string, boolean?][]) => ({
  length: rows.length,
  getLine: (index: number) => {
    if (!rows[index]) return undefined;
    const [text, isWrapped = false] = rows[index];
    return { isWrapped, translateToString: (trim?: boolean) => (trim ? text.trimEnd() : text) };
  },
});

test("copied text rejoins wrapped rows and drops padding and trailing blank rows", () => {
  assert.equal(terminalText(buffer([["$ echo hello   "], ["a long li"], ["ne that wrapped  ", true], [""], ["done"], ["   "], [""]])),
    "$ echo hello\na long line that wrapped\n\ndone");
  // Spaces at a wrap point belong to the line.
  assert.equal(terminalText(buffer([["one two "], ["three", true]])), "one two three");
  assert.equal(terminalText(buffer([[""], [""]])), "");
});
