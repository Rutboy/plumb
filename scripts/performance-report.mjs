import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Read only the aggregate samples produced by --performance. Keep raw counters
// local. CPU is expressed in core seconds, I/O is Windows transfer volume.
const paths = process.argv.slice(2);
assert(paths.length, "Pass one or more run directories");
const round = (n) => Number(n.toFixed(2));
const mib = (n) => round(n / 1048576);
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q) => sorted[Math.ceil(q * sorted.length) - 1];
  const median = (at(0.5) + sorted[Math.floor(sorted.length / 2)]) / 2;
  return [sorted.length, round(median), round(at(0.95)), round(at(1))];
}
function memory(row) {
  const sum = (field) => row.tree.reduce((n, p) => n + Number(p[field]), 0);
  return {
    stage: row.metric,
    cycle: row.cycle,
    seconds: round(row.ms / 1000),
    processes: row.tree.length,
    workingMiB: mib(sum("WorkingSetSize")),
    privateMiB: mib(sum("PrivatePageCount")),
    cpuSeconds: round((sum("UserModeTime") + sum("KernelModeTime")) / 1e7),
    readMiB: mib(sum("ReadTransferCount")),
    writeMiB: mib(sum("WriteTransferCount")),
    jsMiB: row.heap && mib(row.heap.usedSize),
    nodes: row.dom?.nodes,
    listeners: row.dom?.jsEventListeners,
    editors: row.editors,
    dbMiB: row.db !== undefined ? mib(row.db) : undefined,
    walMiB: row.wal !== undefined ? mib(row.wal) : undefined,
  };
}
for (const path of paths) {
  const rows = JSON.parse(readFileSync(join(path, "results.json"), "utf8"));
  for (const size of new Set(rows.map((r) => r.size))) {
    const group = rows.filter((r) => r.size === size);
    const measures = {};
    const add = (name, value) => {
      if (Number.isFinite(value)) (measures[name] ??= []).push(value);
    };
    const resources = [];
    for (const row of group) {
      if (row.tree) {
        resources.push(memory(row));
        continue;
      }
      add(row.metric, row.ms);
      if (row.metric === "snapshot") {
        for (const key of ["bytes", "parse", "stringify", "search"]) add("snapshot." + key, row[key]);
      }
      if (row.metric === "ready") {
        add("spawnToNavigation", row.nativeToNavigation);
        add("spawnToFirstPaint", row.nativeToNavigation + row.fcp);
        add("navigationToDOM", row.dom);
      }
      if (row.keys) for (const value of row.keys) add("typing", value);
      if (row.writes) for (const value of row.writes) add("setItem", value.duration);
    }
    const metrics = Object.fromEntries(Object.entries(measures).map(([key, values]) => [key, stats(values)]));
    console.log(JSON.stringify({ path, size, columns: ["count", "median", "p95", "max"], metrics, resources }));
  }
}
