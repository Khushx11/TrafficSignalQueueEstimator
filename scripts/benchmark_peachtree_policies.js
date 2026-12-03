"use strict";

const assert = require("node:assert/strict");
const {seeds, simulate, summarise} = require("./benchmark_policies");
const data = require("../data/peachtree-intersection3-entry-counts.json");
const {counts, calibration_seconds: split} = data;
const policies = ["fixed", "actuated", "queueAware", "protectedQueueAware"];
const sum = rows => rows.reduce((total, row) => total.map((n, i) => n + row[i]), [0, 0, 0, 0]);
const fit = counts.slice(0, split);
const holdout = counts.slice(split);
const blockSize = 30;
const blocks = Array.from({length: fit.length / blockSize}, (_, i) => fit.slice(i * blockSize, (i + 1) * blockSize));

function bootstrap(seed) {
  let state = seed;
  return Array.from({length: holdout.length / blockSize}, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return blocks[state % blocks.length];
  }).flat();
}

function compare(vehicles, pedestrianEvery, seed) {
  // Pedestrian calls are synthetic and shared across the four policies.
  const input = vehicles.map((row, time) => ({vehicles: row, pedestrian: time % pedestrianEvery === 7}));
  const demand = sum(vehicles).reduce((a, b) => a + b);
  const calls = input.filter(row => row.pedestrian).length;
  return {seed, observedVehicleEntries: sum(vehicles), pedestrians: calls,
    policies: Object.fromEntries(policies.map(policy => {
      const score = simulate(input, policy);
      assert.equal(score.vehiclesServed + score.vehicleBacklog, demand);
      assert.equal(score.pedestriansServed + score.pedestrianBacklog, calls);
      return [policy, score];
    }))};
}

const scenarios = {};
for (const [name, every] of [["regularWalk", 47], ["pedestrianSurge", 12]]) {
  const runs = seeds.map(seed => compare(bootstrap(seed), every, seed));
  scenarios[name] = {calibrationBootstrap: runs,
    calibrationSummary: Object.fromEntries(policies.map(policy => [policy, summarise(runs, policy)])),
    chronologicalHoldout: compare(holdout, every, null)};
}
console.log(JSON.stringify({source: data.source, intersection: data.intersection_id,
  approachOrder: data.approach_order, calibrationSeconds: fit.length, holdoutSeconds: holdout.length,
  calibrationEntryCounts: sum(fit), holdoutEntryCounts: sum(holdout),
  calibrationScope: "Observed through-vehicle entry profiles only; entries used as demand proxy",
  siteCalibration: false, scenarios}, null, 2));
