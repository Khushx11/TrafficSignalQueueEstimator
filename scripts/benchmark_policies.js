"use strict";

const assert = require("node:assert/strict");

// One-second, finite-storage queue model. No connection to a signal controller.
const duration = 1800;
const seeds = [419, 821, 1229, 1723, 2221, 2719, 3217, 3719, 4211, 4721, 5227, 5717];
const storage = [16, 24, 16, 18];
const policies = ["fixed", "actuated", "queueAware", "protectedQueueAware"];
const loads = {
  light: {vehicles: [.045, .045, .045, .045], pedestrians: .018},
  balanced: {vehicles: [.085, .085, .085, .085], pedestrians: .025},
  asymmetric: {vehicles: [.06, .22, .05, .08], pedestrians: .025},
  pedestrianSurge: {vehicles: [.08, .12, .08, .10], pedestrians: .13},
  oversaturated: {vehicles: [.14, .23, .14, .16], pedestrians: .045},
};

function arrivals(load, seed) {
  let state = seed;
  function draw() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  }
  return Array.from({length: duration}, () => ({
    vehicles: load.vehicles.map(rate => draw() < rate),
    pedestrian: draw() < load.pedestrians,
  }));
}

function simulate(input, policy, sensor = null) {
  const queues = storage.map(() => []);
  const upstream = storage.map(() => []);
  const pedestrians = [];
  const servedVehicles = [];
  const servedPedestrians = [];
  const peakByApproach = storage.map(() => 0);
  let spillbackApproachSeconds = 0, peakTotalQueue = 0, vehicleDelay = 0, pedestrianDelay = 0;
  let stage = "clearance", lane = -1, cursor = 0, started = 0, until = 0;
  let lastWalk = -Infinity, vehiclePhases = 0;
  let interrupted = 0, fallbackPhases = 0, falseEmptySamples = 0, unavailableSamples = 0;
  const lastGreen = storage.map(() => 0);
  const fixed = policy === "fixed";
  const aware = policy === "queueAware" || policy === "protectedQueueAware";

  for (const [time, event] of input.entries()) {
    event.vehicles.forEach((arrived, i) => {
      for (let n = 0; n < Number(arrived); n++) upstream[i].push(time);
      if (upstream[i].length && queues[i].length < storage[i]) queues[i].push(upstream[i].shift());
    });
    if (event.pedestrian) pedestrians.push(time);

    const counts = queues.map((queue, i) => sensor ? sensor.observe(queue.length, time, i) : queue.length);
    if (sensor) {
      counts.forEach((count, i) => {
        if (count === null) unavailableSamples++;
        if (count === 0 && queues[i].length) falseEmptySamples++;
      });
    }
    const missing = sensor?.fallback ? counts.map((count, i) => count === null ? i : -1).filter(i => i >= 0) : [];
    const unavailable = missing.length > 0 && (sensor.fallback !== "selective" || missing.length === storage.length);
    const blindGreen = sensor?.fallback === "selective" && counts[lane] === null;
    const observed = counts.map(count => count ?? 0);
    if (stage === "green" && !fixed && !unavailable && !blindGreen && time - started >= 8 && !observed[lane]) until = time;
    if (time >= until) {
      if (stage === "green" || stage === "walk") {
        until = time + (stage === "walk" ? 16 : 5);
        stage = "clearance";
      } else {
        const regularlyDue = vehiclePhases >= 4;
        const expedited = policy === "protectedQueueAware" && pedestrians.length &&
          time - pedestrians[0] >= 45 && time - lastWalk >= 30;
        const waitingLanes = observed.map((_, i) => i).filter(i => observed[i]);
        const blindDue = !unavailable && missing.length
          ? missing.filter(i => !waitingLanes.length || time - lastGreen[i] >= 45)
            .sort((a, b) => lastGreen[a] - lastGreen[b] || (a - cursor + storage.length) % storage.length -
              (b - cursor + storage.length) % storage.length)[0]
          : undefined;
        if (pedestrians.length && (regularlyDue || expedited || (!fixed && !unavailable && !waitingLanes.length))) {
          if (expedited && !regularlyDue) interrupted++;
          stage = "walk";
          until = time + 7;
          lastWalk = time;
          vehiclePhases = 0;
        } else if (!fixed && !unavailable && blindDue === undefined && !waitingLanes.length) {
          until = time + 1;
        } else {
          const roundRobin = queues.map((_, i) => (i + cursor) % queues.length);
          const candidates = roundRobin.filter(i => observed[i]);
          const overdue = candidates.filter(i => time - (sensor ? lastGreen[i] : queues[i][0]) >= 90);
          if (fixed || unavailable) lane = cursor;
          else if (blindDue !== undefined) lane = blindDue;
          else if (overdue.length) lane = overdue.reduce((a, b) => (sensor ? lastGreen[a] <= lastGreen[b] : queues[a][0] <= queues[b][0]) ? a : b);
          else if (aware) lane = candidates.reduce((a, b) => observed[a] >= observed[b] ? a : b);
          else lane = candidates[0];
          cursor = (lane + 1) % queues.length;
          stage = "green";
          started = time;
          lastGreen[lane] = time;
          const fallbackGreen = unavailable || blindDue !== undefined;
          if (fallbackGreen) fallbackPhases++;
          until = time + (fixed || fallbackGreen || !aware ? 18 : Math.max(8, Math.min(36, 2 * observed[lane] + 4)));
          vehiclePhases++;
        }
      }
    }

    if (stage === "walk") {
      while (pedestrians.length) servedPedestrians.push(time - pedestrians.shift());
    } else if (stage === "green" && (time - started) % 2 === 1 && queues[lane].length) {
      servedVehicles.push(time - queues[lane].shift());
    }
    const laneCounts = queues.map((queue, i) => queue.length + upstream[i].length);
    laneCounts.forEach((count, i) => { peakByApproach[i] = Math.max(peakByApproach[i], count); });
    const total = laneCounts.reduce((a, b) => a + b, 0);
    peakTotalQueue = Math.max(peakTotalQueue, total);
    spillbackApproachSeconds += upstream.filter(queue => queue.length).length;
    vehicleDelay += total;
    pedestrianDelay += pedestrians.length;
  }

  const unfinished = queues.flatMap((queue, i) => queue.concat(upstream[i]));
  const longest = (served, waiting) => Math.max(0, ...served, ...waiting.map(time => input.length - time));
  return {vehicleDelay, pedestrianDelay,
    meanObservedVehicleDelay: vehicleDelay / Math.max(1, servedVehicles.length + unfinished.length),
    meanObservedPedestrianDelay: pedestrianDelay / Math.max(1, servedPedestrians.length + pedestrians.length),
    longestVehicleWait: longest(servedVehicles, unfinished),
    longestPedestrianWait: longest(servedPedestrians, pedestrians),
    peakTotalQueue, peakByApproach, spillbackApproachSeconds,
    vehiclesServed: servedVehicles.length, pedestriansServed: servedPedestrians.length,
    vehicleBacklog: unfinished.length, pedestrianBacklog: pedestrians.length,
    expeditedWalks: interrupted,
    ...(sensor ? {fallbackPhases, falseEmptySamples, unavailableSamples} : {})};
}

function summarise(runs, policy) {
  const metrics = Object.keys(runs[0].policies[policy]).filter(key => key !== "peakByApproach");
  return Object.fromEntries(metrics.map(key => {
    const values = runs.map(run => run.policies[policy][key]).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return [key, {median: (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2, min: values[0], max: values.at(-1)}];
  }));
}

if (require.main === module) {
  const scenarios = Object.fromEntries(Object.entries(loads).map(([name, load]) => {
    const runs = seeds.map(seed => {
      const input = arrivals(load, seed);
      const demand = input.reduce((counts, row) => ({
        vehicles: counts.vehicles + row.vehicles.filter(Boolean).length,
        pedestrians: counts.pedestrians + Number(row.pedestrian),
      }), {vehicles: 0, pedestrians: 0});
      const results = Object.fromEntries(policies.map(policy => {
        const result = simulate(input, policy);
        assert.equal(result.vehiclesServed + result.vehicleBacklog, demand.vehicles);
        assert.equal(result.pedestriansServed + result.pedestrianBacklog, demand.pedestrians);
        return [policy, result];
      }));
      return {seed, arrivals: demand, policies: results};
    });
    return [name, {load, runs, summary: Object.fromEntries(policies.map(policy => [policy, summarise(runs, policy)])),
      protectedImprovesBoth: Object.fromEntries(["fixed", "actuated", "queueAware"].map(baseline =>
        [baseline, runs.filter(({policies: p}) =>
          p.protectedQueueAware.vehicleDelay < p[baseline].vehicleDelay &&
          p.protectedQueueAware.pedestrianDelay < p[baseline].pedestrianDelay).length]))}];
  }));
  console.log(JSON.stringify({duration, seeds, storage, approachOrder: ["North", "East", "South", "West"],
    calibrated: false, scenarios}, null, 2));
}

module.exports = {arrivals, duration, loads, seeds, simulate, summarise};
