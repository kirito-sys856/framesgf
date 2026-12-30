import test from "node:test";
import assert from "node:assert/strict";
import { parseRetentionCsv } from "./retentionCsv";

test("parseRetentionCsv parses YouTube Studio percentage CSV and maps onto timelineDurationMs", () => {
  const csv = [
    "\uFEFF\"Video position (%)\",\"Absolute audience retention (%)\"",
    "0,100",
    "25,84",
    "50,62",
    "75,58",
    "100,45",
  ].join("\r\n");

  const res = parseRetentionCsv(csv, 20_000);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.unit, "percent");
  assert.equal(res.points.length, 5);
  assert.equal(res.points[2].timeMs, 10_000);
  assert.equal(res.dropOffs[0].dropPct, 22);
  assert.equal(res.dropOffs[0].startMs, 5_000);
});

test("parseRetentionCsv supports second-based and localized headers", () => {
  const csv = [
    "Elapsed video time (seconds),Audience retention (%)",
    "0,98",
    "4,88",
    "8,64",
    "12,60",
  ].join("\n");

  const res = parseRetentionCsv(csv, 12_000);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.unit, "seconds");
  assert.equal(res.points[2].timeMs, 8_000);
  assert.equal(res.dropOffs[0].dropPct, 24);

  const germanCsv = [
    "Zeitposition (%),Bindungsrate (%)",
    "0,1.0",
    "0.5,0.72",
    "1.0,0.55",
  ].join("\n");
  const deRes = parseRetentionCsv(germanCsv, 30_000);
  assert.equal(deRes.ok, true);
  if (!deRes.ok) return;
  assert.equal(deRes.points[1].timeMs, 15_000);
  assert.equal(deRes.points[1].retentionPct, 72);
});

test("parseRetentionCsv returns explicit schema error banner for unrecognized columns", () => {
  const bad = ["Date,Impressions,CTR", "2026-01-01,1200,4.2", "2026-01-02,1500,5.0"].join("\n");
  const res = parseRetentionCsv(bad, 15_000);
  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.match(res.error, /Unrecognized retention CSV schema/);
  assert.deepEqual(res.headersFound, ["Date", "Impressions", "CTR"]);
});
