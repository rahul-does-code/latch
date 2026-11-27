import type { Terminal } from "@xterm/xterm";

const HOLD_MS = 450;
/** A finger that travels this far before the hold ends is scrolling. */
const SLOP = 10;

interface Box { left: number; top: number; width: number; height: number }
const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

export function cellAt(x: number, y: number, box: Box, cols: number, rows: number) {
  return {
    col: clamp(Math.floor((x - box.left) / (box.width / cols)), cols - 1),
    row: clamp(Math.floor((y - box.top) / (box.height / rows)), rows - 1),
  };
}

/** Columns [start, end) of the run without spaces around `col`. An empty cell is the second half of a wide character. */
export function wordAt(cells: string[], col: number): [number, number] {
  const solid = (index: number) => index >= 0 && index < cells.length && cells[index] !== " ";
  if (!solid(col)) return [col, col + 1];
  let start = col, end = col + 1;
  while (solid(start - 1)) start--;
  while (solid(end)) end++;
  return [start, end];
}

/** The selection covering the first word and the cell now under the finger. Offsets count cells from the buffer start. */
export function span(word: { start: number; end: number }, at: number, cols: number) {
  const start = Math.min(word.start, at), end = Math.max(word.end, at + 1);
  return { col: start % cols, row: Math.floor(start / cols), length: end - start };
}

/** Lines to scroll for a finger that moved `travel` pixels: moving down goes back, so it is negative. */
export function scrollSteps(travel: number, rowHeight: number) {
  const moved = Math.trunc(travel / rowHeight);
  return { lines: 0 - moved, rest: travel - moved * rowHeight };
}

/**
 * Lets a finger select and scroll terminal text, which xterm.js only does for a mouse:
 * a swipe scrolls, press and hold takes a word, dragging extends it, and a tap clears it.
 */
export function touchSelect(node: HTMLElement, term: Terminal): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scroller: ReturnType<typeof setInterval> | undefined;
  let word: { start: number; end: number } | null = null;
  let origin = { x: 0, y: 0 }, last = origin;
  let tap = false;
  let swiping = false, travel = 0;

  const under = () => {
    const box = node.querySelector(".xterm-screen")!.getBoundingClientRect();
    const { col, row } = cellAt(last.x, last.y, box, term.cols, term.rows);
    return { col, line: term.buffer.active.viewportY + row, box };
  };
  const extend = () => {
    if (!word) return;
    const { col, line } = under();
    const next = span(word, line * term.cols + col, term.cols);
    term.select(next.col, next.row, next.length);
  };
  const swipe = (distance: number) => {
    const { box } = under();
    const { lines, rest } = scrollSteps(travel + distance, box.height / term.rows);
    travel = rest;
    if (!lines) return;
    if (term.buffer.active.type === "normal" && term.modes.mouseTrackingMode === "none") {
      term.scrollLines(lines);
      return;
    }
    // A full-screen program scrolls itself: give it what a mouse wheel would.
    const screen = node.querySelector(".xterm-screen")!;
    for (let line = 0; line < Math.abs(lines); line++) {
      screen.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true,
        clientX: last.x, clientY: last.y, deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: Math.sign(lines) }));
    }
  };
  const hold = () => {
    const { col, line } = under();
    const row = term.buffer.active.getLine(line);
    if (!row) return;
    const cells = Array.from({ length: term.cols }, (_, index) => {
      const cell = row.getCell(index);
      return cell?.getWidth() === 0 ? "" : cell?.getChars() || " ";
    });
    const [start, end] = wordAt(cells, col);
    word = { start: line * term.cols + start, end: line * term.cols + end };
    tap = false;
    extend();
    // Scroll while the finger rests against the top or bottom edge.
    scroller = setInterval(() => {
      const { box } = under();
      const edge = box.height / term.rows;
      const step = last.y < box.top + edge ? -1 : last.y > box.bottom - edge ? 1 : 0;
      if (step) { term.scrollLines(step); extend(); }
    }, 80);
  };
  const stop = () => { clearTimeout(timer); clearInterval(scroller); word = null; };

  const start = (event: TouchEvent) => {
    stop();
    swiping = false; travel = 0;
    tap = event.touches.length === 1;
    if (!tap) return;
    origin = last = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY };
    timer = setTimeout(hold, HOLD_MS);
  };
  const move = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!touch) return;
    const previous = last;
    last = { x: touch.clientX, y: touch.clientY };
    if (word) {
      // The finger is selecting, so the terminal must not scroll with it.
      event.preventDefault(); event.stopPropagation();
      extend();
    } else if (swiping) {
      event.preventDefault();
      swipe(last.y - previous.y);
    } else if (event.touches.length === 1 && Math.hypot(last.x - origin.x, last.y - origin.y) > SLOP) {
      clearTimeout(timer); tap = false; swiping = true;
      event.preventDefault();
      swipe(last.y - origin.y);
    }
  };
  const end = (event: TouchEvent) => {
    // Stops the browser's imitation click, which would clear a new selection or open the keyboard after a swipe.
    if (word || swiping) event.preventDefault();
    else if (tap && event.type === "touchend") term.clearSelection();
    stop();
  };
  const menu = (event: Event) => event.preventDefault();

  const options = { capture: true, passive: false };
  node.addEventListener("touchstart", start, options);
  node.addEventListener("touchmove", move, options);
  node.addEventListener("touchend", end, options);
  node.addEventListener("touchcancel", end, options);
  node.addEventListener("contextmenu", menu);
  return () => {
    stop();
    node.removeEventListener("touchstart", start, options);
    node.removeEventListener("touchmove", move, options);
    node.removeEventListener("touchend", end, options);
    node.removeEventListener("touchcancel", end, options);
    node.removeEventListener("contextmenu", menu);
  };
}
