import { describe, expect, it } from "vitest";
import { Autopilot, simulateAutopilot } from "../src/game/autopilot";
import { generateDailyTrack, generateShowcaseTrack, generateTrack } from "../src/game/track";
import { RunSim } from "../src/game/sim";

describe("autopilot completability", () => {
  it("finishes 150 diverse blocks without falling into a gap", () => {
    const failures: string[] = [];
    const times: number[] = [];
    for (let i = 0; i < 150; i++) {
      const track = generateTrack({ mode: "custom", seed: `AUTO-${i}-${i * 104729}` });
      const sim = simulateAutopilot(track);
      if (!sim.finished) failures.push(`${track.seedString}: did not finish (s=${sim.s.toFixed(1)})`);
      else {
        times.push(sim.finishTime);
        if (sim.reorgs > 0) failures.push(`${track.seedString}: fell ${sim.reorgs} time(s), time=${sim.finishTime.toFixed(2)}`);
      }
    }
    if (failures.length) console.log(failures.slice(0, 20).join("\n"));
    expect(failures).toEqual([]);
    const min = Math.min(...times);
    const max = Math.max(...times);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    console.log(`Autopilot 150 blocks: avg=${avg.toFixed(2)}s min=${min.toFixed(2)}s max=${max.toFixed(2)}s`);
    expect(avg).toBeGreaterThan(36);
    expect(avg).toBeLessThan(50);
  });

  it("collects all three nonces on most blocks", () => {
    let perfect = 0;
    let totalNonces = 0;
    for (let i = 0; i < 80; i++) {
      const track = generateTrack({ mode: "custom", seed: `NONCE-${i}-${i * 7919}` });
      const sim = simulateAutopilot(track);
      totalNonces += sim.nonces;
      if (sim.nonces === 3) perfect += 1;
    }
    console.log(`Autopilot nonces: ${totalNonces}/240 (perfect runs: ${perfect}/80)`);
    // The bot is a baseline, not a perfect player; still, most nonces should be collectible on the line.
    expect(totalNonces).toBeGreaterThanOrEqual(220);
  });

  it("beats or gets close to the displayed target time", () => {
    let beaten = 0;
    let deltas: number[] = [];
    for (let i = 0; i < 40; i++) {
      const track = generateTrack({ mode: "custom", seed: `TARGET-${i}` });
      const sim = simulateAutopilot(track);
      const delta = sim.finishTime - track.parTime;
      deltas.push(delta);
      if (delta <= 0) beaten += 1;
    }
    const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    console.log(`Autopilot vs target: beat ${beaten}/40, avg delta ${avg.toFixed(2)}s (min ${Math.min(...deltas).toFixed(2)}, max ${Math.max(...deltas).toFixed(2)})`);
    expect(beaten).toBeGreaterThanOrEqual(30);
  });

  it("finishes today's daily block and the showcase block", () => {
    const daily = simulateAutopilot(generateDailyTrack());
    expect(daily.finished).toBe(true);
    expect(daily.finishTime).toBeLessThan(daily.track.parTime + 2);
    const showcase = simulateAutopilot(generateShowcaseTrack());
    expect(showcase.finished).toBe(true);
  });

  it("finishes with flashy dashes enabled (attract mode)", () => {
    const track = generateShowcaseTrack();
    const sim = simulateAutopilot(track, { flashy: true });
    expect(sim.finished).toBe(true);
    expect(sim.reorgs).toBe(0);
  });

  it("works at 60 Hz and 30 Hz step sizes too", () => {
    for (const hz of [60, 30]) {
      const track = generateTrack({ mode: "custom", seed: "STEP-TEST" });
      const sim = new RunSim(track);
      const pilot = new Autopilot();
      const dt = 1 / hz;
      let guard = 0;
      while (!sim.finished && guard < hz * 120) {
        sim.step(dt, pilot.decide(sim));
        guard++;
      }
      expect(sim.finished).toBe(true);
      expect(sim.reorgs).toBe(0);
    }
  });
});
