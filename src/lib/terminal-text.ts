interface Rows {
  length: number;
  getLine(index: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
}

/** A terminal's contents as text to copy: wrapped rows are rejoined. */
export function terminalText(buffer: Rows): string {
  const lines: string[] = [];
  for (let index = 0; index < buffer.length; index++) {
    const row = buffer.getLine(index);
    if (!row) continue;
    // A row that continues keeps its trailing spaces.
    const text = row.translateToString(!buffer.getLine(index + 1)?.isWrapped);
    if (row.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join("\n").replace(/\n+$/, "");
}
