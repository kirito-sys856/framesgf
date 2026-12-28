import type { NormalizedRect, SafeZoneInsets } from "../schemas/common";
import type { GridCell, GridLayoutSpec } from "../schemas/videoAnalysis";

export const DEFAULT_SAFE_ZONE: SafeZoneInsets = {
  top: 0.08,
  right: 0.05,
  bottom: 0.14,
  left: 0.05,
};

function normalizeWeights(weights: number[], expectedCount: number): number[] {
  const safeCount = Math.max(1, Math.round(expectedCount));
  const cleaned =
    weights.length === safeCount && weights.every((w) => Number.isFinite(w) && w > 0)
      ? weights
      : Array.from({ length: safeCount }, () => 1);
  const sum = cleaned.reduce((acc, w) => acc + w, 0);
  return cleaned.map((w) => w / sum);
}

/**
 * Single source of truth for grid/table cell geometry.
 * Always derives normalized rect from rowHeights, colWidths, gutterRatio, and safeZone.
 */
export function computeGridCellRects(
  layout: Pick<
    GridLayoutSpec,
    "rows" | "columns" | "rowHeights" | "colWidths" | "gutterRatio" | "cells"
  > & { safeZone?: SafeZoneInsets }
): GridCell[] {
  const rows = Math.max(1, Math.round(layout.rows));
  const cols = Math.max(1, Math.round(layout.columns));
  const safeZone = layout.safeZone ?? DEFAULT_SAFE_ZONE;
  const gutter = Math.max(0, Math.min(0.1, Number.isFinite(layout.gutterRatio) ? layout.gutterRatio : 0.02));

  const rowWeights = normalizeWeights(layout.rowHeights, rows);
  const colWeights = normalizeWeights(layout.colWidths, cols);

  const availW = Math.max(0.1, 1 - safeZone.left - safeZone.right);
  const availH = Math.max(0.1, 1 - safeZone.top - safeZone.bottom);

  const totalGutterX = gutter * Math.max(0, cols - 1);
  const totalGutterY = gutter * Math.max(0, rows - 1);
  const usableW = Math.max(0.05, availW - totalGutterX);
  const usableH = Math.max(0.05, availH - totalGutterY);

  // Prefix sums for row/column offsets
  const colOffsets: number[] = [safeZone.left];
  const colSizes: number[] = colWeights.map((w) => w * usableW);
  for (let c = 0; c < cols; c++) {
    colOffsets.push(colOffsets[c] + colSizes[c] + (c < cols - 1 ? gutter : 0));
  }

  const rowOffsets: number[] = [safeZone.top];
  const rowSizes: number[] = rowWeights.map((w) => w * usableH);
  for (let r = 0; r < rows; r++) {
    rowOffsets.push(rowOffsets[r] + rowSizes[r] + (r < rows - 1 ? gutter : 0));
  }

  return layout.cells.map((cell) => {
    const startCol = Math.max(0, Math.min(cols - 1, Math.floor(cell.col)));
    const startRow = Math.max(0, Math.min(rows - 1, Math.floor(cell.row)));
    const endCol = Math.max(startCol + 1, Math.min(cols, startCol + Math.max(1, Math.floor(cell.colSpan))));
    const endRow = Math.max(startRow + 1, Math.min(rows, startRow + Math.max(1, Math.floor(cell.rowSpan))));

    const x = colOffsets[startCol];
    const y = rowOffsets[startRow];
    let w = 0;
    for (let c = startCol; c < endCol; c++) {
      w += colSizes[c] + (c < endCol - 1 ? gutter : 0);
    }
    let h = 0;
    for (let r = startRow; r < endRow; r++) {
      h += rowSizes[r] + (r < endRow - 1 ? gutter : 0);
    }

    const computedRect: NormalizedRect = {
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      w: Number(w.toFixed(4)),
      h: Number(h.toFixed(4)),
    };

    return {
      ...cell,
      row: startRow,
      col: startCol,
      rowSpan: endRow - startRow,
      colSpan: endCol - startCol,
      computedRect,
    };
  });
}

export function gridToCssTemplate(layout: Pick<GridLayoutSpec, "rows" | "columns" | "rowHeights" | "colWidths">): {
  gridTemplateColumns: string;
  gridTemplateRows: string;
} {
  const rowWeights = normalizeWeights(layout.rowHeights, layout.rows);
  const colWeights = normalizeWeights(layout.colWidths, layout.columns);
  return {
    gridTemplateColumns: colWeights.map((w) => `${(w * 100).toFixed(2)}%`).join(" "),
    gridTemplateRows: rowWeights.map((w) => `${(w * 100).toFixed(2)}%`).join(" "),
  };
}
