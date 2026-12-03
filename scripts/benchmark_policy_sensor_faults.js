"use strict";

const assert = require("node:assert/strict");
const {arrivals, duration, loads, seeds, simulate, summarise} = require("./benchmark_policies");

const faultProfiles = {
  clear: count => count,
  eastOutage: (count, time, lane) => lane === 1 && time % 180 >= 120 ? null : count,
  allOutage: (count, time) => time % 180 >= 120 ? null : count,
  eastUndercount: (count, time, lane) => lane === 1 && time % 120 >= 45 ? Math.floor(count * .4) : count,
};

const scenarios = {};
for (const name of ["balanced", "asymmetric", "pedestrianSurge"]) {
  const inputs = seeds.map(seed => arrivals(loads[name], seed));
  const load = {};
  for (const [fault, observe] of Object.entries(faultProfiles)) {
    const runs = inputs.map((input, i) => {
      const fixed = simulate(input, "fixed");
      const fallback = simulate(input, "protectedQueueAware", {observe, fallback: true});
      const zeroFill = simulate(input, "protectedQueueAware", {observe, fallback: false});
      const selective = simulate(input, "protectedQueueAware", {observe, fallback: "selective"});
      for (const policy of [fallback, zeroFill, selective]) {
        assert.equal(policy.vehiclesServed + policy.vehicleBacklog, fixed.vehiclesServed + fixed.vehicleBacklog);
        assert.equal(policy.pedestriansServed + policy.pedestrianBacklog, fixed.pedestriansServed + fixed.pedestrianBacklog);
      }
      if (fault === "eastOutage") assert.equal(fallback.unavailableSamples, duration / 3);
      if (fault === "allOutage") assert.equal(fallback.unavailableSamples, 4 * duration / 3);
      if (fault === "clear" || fault === "eastUndercount") {
        assert.deepEqual(selective, zeroFill);
        assert.deepEqual(fallback, zeroFill);
      }
      else assert.ok(fallback.fallbackPhases > 0);
      if (fault === "allOutage") assert.deepEqual(selective, fallback);
      if (fault === "eastOutage") assert.ok(selective.fallbackPhases > 0);
      return {seed: seeds[i], policies: {fixed, fallback, zeroFill, selective}};
    });
    load[fault] = {runs, summary: Object.fromEntries(["fixed", "fallback", "zeroFill", "selective"]
      .map(policy => [policy, summarise(runs, policy)]))};
  }
  scenarios[name] = load;
}
console.log(JSON.stringify({duration, seeds, calibrated: false, scenarios}, null, 2));
