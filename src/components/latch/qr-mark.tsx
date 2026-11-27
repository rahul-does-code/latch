const SIZE = 29;

function buildMatrix(seed: string): boolean[][] {
  const matrix = Array.from({ length: SIZE }, () => Array<boolean>(SIZE).fill(false));

  const finder = (row: number, col: number) => {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const edge = x === 0 || y === 0 || x === 6 || y === 6;
        const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        const cell = matrix[row + y];
        if (cell) cell[col + x] = edge || core;
      }
    }
  };

  finder(0, 0);
  finder(0, SIZE - 7);
  finder(SIZE - 7, 0);

  for (let i = 8; i < SIZE - 8; i++) {
    const row = matrix[6];
    const timing = matrix[i];
    if (row) row[i] = i % 2 === 0;
    if (timing) timing[6] = i % 2 === 0;
  }

  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);

  const reserved = (row: number, col: number) =>
    (row < 8 && col < 8) ||
    (row < 8 && col >= SIZE - 8) ||
    (row >= SIZE - 8 && col < 8) ||
    row === 6 ||
    col === 6;

  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) {
      if (reserved(row, col)) continue;
      hash = Math.imul(hash ^ (row * 131 + col), 16777619);
      const cell = matrix[row];
      if (cell) cell[col] = (hash >>> 0) % 3 !== 0;
    }
  }

  return matrix;
}

const MATRIX = buildMatrix("latch-pair-macbook-pro");

function inFinder(row: number, col: number) {
  return (row < 7 && col < 7) || (row < 7 && col >= SIZE - 7) || (row >= SIZE - 7 && col < 7);
}

export function QrMark({ className }: { className?: string }) {
  const cells: { row: number; col: number }[] = [];
  MATRIX.forEach((row, rowIndex) => {
    row.forEach((on, colIndex) => {
      if (on) cells.push({ row: rowIndex, col: colIndex });
    });
  });

  return (
    <svg
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className={className}
      role="img"
      aria-label="Pairing QR code printed by Latch in Terminal"
      shapeRendering="geometricPrecision"
    >
      <rect width={SIZE} height={SIZE} className="fill-paper" />
      {cells.map((cell) => (
        <rect
          key={`${cell.row}-${cell.col}`}
          x={cell.col + 0.08}
          y={cell.row + 0.08}
          width="0.84"
          height="0.84"
          rx={inFinder(cell.row, cell.col) ? 0.08 : 0.22}
          className="fill-ink"
        />
      ))}
    </svg>
  );
}
