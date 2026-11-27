import { test } from "node:test";
import assert from "node:assert/strict";
import { cellAt, scrollSteps, span, wordAt } from "./touch-select.ts";

const cells = (text: string) => [...text];

test("a point maps to the cell under it and stays inside the terminal", () => {
  const box = { left: 10, top: 20, width: 800, height: 240 };
  assert.deepEqual(cellAt(10, 20, box, 80, 24), { col: 0, row: 0 });
  assert.deepEqual(cellAt(125, 45, box, 80, 24), { col: 11, row: 2 });
  assert.deepEqual(cellAt(-50, 9999, box, 80, 24), { col: 0, row: 23 });
  assert.deepEqual(cellAt(9999, -50, box, 80, 24), { col: 79, row: 0 });
});

test("a long press takes the whole word, including paths and links", () => {
  const line = cells("cat ~/a-b/c.txt  ok");
  assert.deepEqual(wordAt(line, 7), [4, 15]);
  assert.deepEqual(wordAt(line, 0), [0, 3]);
  assert.deepEqual(wordAt(line, 18), [17, 19]);
});

test("a long press on a space takes that cell only", () => {
  assert.deepEqual(wordAt(cells("a  b"), 1), [1, 2]);
});

test("the second half of a wide character stays in its word", () => {
  assert.deepEqual(wordAt(["a", " ", "漢", "", "字", "", " "], 3), [2, 6]);
});

test("dragging extends the selection forwards or backwards from the first word", () => {
  const word = { start: 84, end: 87 };
  assert.deepEqual(span(word, 85, 80), { col: 4, row: 1, length: 3 });
  assert.deepEqual(span(word, 170, 80), { col: 4, row: 1, length: 87 });
  assert.deepEqual(span(word, 2, 80), { col: 2, row: 0, length: 85 });
});

test("a swipe scrolls whole lines and carries the rest to the next movement", () => {
  assert.deepEqual(scrollSteps(35, 16), { lines: -2, rest: 3 });
  assert.deepEqual(scrollSteps(-35, 16), { lines: 2, rest: -3 });
  assert.deepEqual(scrollSteps(7, 16), { lines: 0, rest: 7 });
});
