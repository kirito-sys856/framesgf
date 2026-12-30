export interface RetentionPoint {
  timeMs: number;
  positionPct: number;
  retentionPct: number;
}

export interface RetentionDropOff {
  id: string;
  startMs: number;
  endMs: number;
  dropPct: number;
  fromRetentionPct: number;
  toRetentionPct: number;
  label: string;
}

export type RetentionCsvResult =
  | {
      ok: true;
      unit: "percent" | "seconds";
      positionHeader: string;
      retentionHeader: string;
      points: RetentionPoint[];
      dropOffs: RetentionDropOff[];
      averageRetentionPct: number;
      mappedToDurationMs: number;
    }
  | {
      ok: false;
      error: string;
      headersFound: string[];
    };

/** RFC-4180-safe CSV parser handling quoted fields, escaped quotes, BOM, and CRLF. */
export function parseCsvRows(rawText: string): string[][] {
  const input = (rawText ?? "").replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      cell = "";
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
    } else if (ch === "\r") {
      if (input[i + 1] === "\n") i++;
      row.push(cell.trim());
      cell = "";
      if (row.some((v) => v.length > 0)) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((v) => v.length > 0)) rows.push(row);
  return rows;
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
}

const PERCENT_POSITION_ALIASES = [
  "video position %",
  "elapsed video time %",
  "position %",
  "percent",
  "percentage",
  "progress",
  "time %",
  "duration %",
  "video position",
  "zeitposition %",
  "position de la video %",
  "posicion del video %",
];

const SECONDS_POSITION_ALIASES = [
  "elapsed video time seconds",
  "elapsed video time sec",
  "elapsed video time s",
  "time seconds",
  "time sec",
  "time s",
  "offset s",
  "seconds",
  "timestamp",
  "elapsed time",
  "zeit sekunden",
];

const RETENTION_VALUE_ALIASES = [
  "absolute audience retention %",
  "absolute audience retention",
  "audience retention %",
  "audience retention",
  "retention %",
  "retention",
  "viewers remaining %",
  "viewers remaining",
  "watched %",
  "bindungsrate %",
  "bindungsrate",
  "retencion %",
  "retencion",
  "relative retention performance",
];

function matchPositionColumn(headers: string[]): { idx: number; unit: "percent" | "seconds" } | null {
  const norm = headers.map(normalizeHeader);
  for (let i = 0; i < norm.length; i++) {
    const h = norm[i];
    if (PERCENT_POSITION_ALIASES.some((alias) => h === alias || h.includes(alias))) {
      return { idx: i, unit: "percent" };
    }
    if (SECONDS_POSITION_ALIASES.some((alias) => h === alias || h.includes(alias))) {
      return { idx: i, unit: "seconds" };
    }
    // Generic fallback when header clearly mentions position + % or second
    if ((h.includes("position") || h.includes("elapsed")) && h.includes("%")) {
      return { idx: i, unit: "percent" };
    }
    if ((h.includes("time") || h.includes("elapsed")) && /\b(s|sec|seconds)\b/.test(h)) {
      return { idx: i, unit: "seconds" };
    }
  }
  return null;
}

function matchRetentionColumn(headers: string[]): number {
  const norm = headers.map(normalizeHeader);
  for (const alias of RETENTION_VALUE_ALIASES) {
    const idx = norm.findIndex((h) => h === alias || h.includes(alias));
    if (idx >= 0) return idx;
  }
  return -1;
}

function parseNumericOrClock(raw: string, unit: "percent" | "seconds"): number | null {
  const clean = raw.trim().replace(/%$/, "").replace(/,/g, "");
  if (!clean) return null;
  if (unit === "seconds" && clean.includes(":")) {
    const parts = clean.split(":").map((p) => Number(p));
    if (parts.some((n) => !Number.isFinite(n))) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

/**
 * Resilient YouTube Studio Retention CSV parser.
 * Normalizes localized/variant headers, supports both 0–100% (or 0–1 decimal) and second-based
 * timelines, maps percentages against `timelineDurationMs`, and emits explicit schema errors.
 */
export function parseRetentionCsv(
  rawText: string,
  timelineDurationMs: number
): RetentionCsvResult {
  const safeDurationMs = Math.max(1_000, Math.round(timelineDurationMs));
  const rows = parseCsvRows(rawText);
  if (rows.length < 2) {
    return {
      ok: false,
      error: "CSV must include a header row and at least one data row.",
      headersFound: rows[0] ?? [],
    };
  }

  const headers = rows[0];
  const posCol = matchPositionColumn(headers);
  const retIdx = matchRetentionColumn(headers);

  if (!posCol || retIdx < 0 || posCol.idx === retIdx) {
    return {
      ok: false,
      error: `Unrecognized retention CSV schema. Expected a position/time column (% or seconds) and an audience retention column. Found: ${headers.join(", ")}.`,
      headersFound: headers,
    };
  }

  const rawPoints: Array<{ pos: number; ret: number }> = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length <= Math.max(posCol.idx, retIdx)) continue;
    const pos = parseNumericOrClock(row[posCol.idx], posCol.unit);
    const ret = parseNumericOrClock(row[retIdx], "percent");
    if (pos === null || ret === null || pos < 0 || ret < 0) continue;
    rawPoints.push({ pos, ret });
  }

  if (rawPoints.length < 2) {
    return {
      ok: false,
      error: `Found matching headers ("${headers[posCol.idx]}", "${headers[retIdx]}") but fewer than 2 valid numeric rows.`,
      headersFound: headers,
    };
  }

  const maxPos = Math.max(...rawPoints.map((p) => p.pos));
  const maxRet = Math.max(...rawPoints.map((p) => p.ret));
  // Handle 0..1 fractional CSV exports gracefully
  const scalePosTo100 = posCol.unit === "percent" && maxPos <= 1.01;
  const scaleRetTo100 = maxRet <= 1.5;

  const points: RetentionPoint[] = rawPoints
    .map((p) => {
      const retentionPct = Math.round(Math.max(0, Math.min(200, scaleRetTo100 ? p.ret * 100 : p.ret)) * 10) / 10;
      if (posCol.unit === "percent") {
        const pct = Math.max(0, Math.min(100, scalePosTo100 ? p.pos * 100 : p.pos));
        return {
          positionPct: Math.round(pct * 10) / 10,
          timeMs: Math.round((pct / 100) * safeDurationMs),
          retentionPct,
        };
      }
      const timeMs = Math.round(p.pos * 1000);
      const pct = Math.max(0, Math.min(100, (timeMs / safeDurationMs) * 100));
      return {
        positionPct: Math.round(pct * 10) / 10,
        timeMs,
        retentionPct,
      };
    })
    .sort((a, b) => a.timeMs - b.timeMs);

  // Detect steepest retention drop-offs (drop >= 6 percentage points between adjacent samples)
  const dropOffs: RetentionDropOff[] = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const drop = Math.round((prev.retentionPct - curr.retentionPct) * 10) / 10;
    if (drop >= 6) {
      dropOffs.push({
        id: `drop_${prev.timeMs}_${curr.timeMs}`,
        startMs: prev.timeMs,
        endMs: curr.timeMs,
        dropPct: drop,
        fromRetentionPct: prev.retentionPct,
        toRetentionPct: curr.retentionPct,
        label: `-${drop.toFixed(1)}% at ${(prev.timeMs / 1000).toFixed(1)}s`,
      });
    }
  }
  dropOffs.sort((a, b) => b.dropPct - a.dropPct);

  const avgRet =
    Math.round((points.reduce((sum, p) => sum + p.retentionPct, 0) / points.length) * 10) / 10;

  return {
    ok: true,
    unit: posCol.unit,
    positionHeader: headers[posCol.idx],
    retentionHeader: headers[retIdx],
    points,
    dropOffs: dropOffs.slice(0, 6),
    averageRetentionPct: avgRet,
    mappedToDurationMs: safeDurationMs,
  };
}
