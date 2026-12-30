/** Formatting + grading helpers shared by the sim, UI and tests. */

export function formatTime(seconds: number, millis = true): string {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const ms = Math.floor((safe - Math.floor(safe)) * 1000);
  if (!millis) return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

export function formatDelta(seconds: number, digits = 3): string {
  const abs = Math.abs(seconds);
  const body = digits === 2 ? abs.toFixed(2) : abs.toFixed(3);
  return `${seconds < 0 ? "−" : "+"}${body}`;
}

export function formatInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** UTC date key, e.g. 2026-12-30. The Daily Block is globally consistent. */
export function utcDateKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

/** Days since the Bitcoin genesis block (2009-01-03 UTC). Used as flavour + daily index. */
export function epochDay(date = new Date()): number {
  const genesis = Date.UTC(2009, 0, 3);
  const today = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((today - genesis) / 86_400_000) + 1;
}

export function dailySeedString(date = new Date()): string {
  return `nonce-rush-daily-v1:${utcDateKey(date)}`;
}

export function formatDateLabel(date = new Date()): string {
  return date
    .toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" })
    .toUpperCase();
}

export type GradeKey = "S" | "A" | "B" | "C";

export interface Grade {
  key: GradeKey;
  label: string;
  sub: string;
  color: string;
}

export function gradeFor(time: number, par: number, nonces: number, totalNonces: number): Grade {
  const allNonces = nonces >= totalNonces;
  if (time <= par - 0.5 && allNonces) {
    return { key: "S", label: "GENESIS SEAL", sub: "Under target · all nonces secured", color: "#ffd37a" };
  }
  if (time <= par + 1.0) {
    return {
      key: "A",
      label: "BLOCK SEALED",
      sub: allNonces ? "Target beaten · all nonces secured" : "Target beaten",
      color: "#ff9a2e",
    };
  }
  if (time <= par + 6.0) {
    return { key: "B", label: "BLOCK CONFIRMED", sub: "Solid work. Cleaner lines next run.", color: "#8ce7ff" };
  }
  return { key: "C", label: "BLOCK ACCEPTED", sub: "The chain moves on. Run it back.", color: "#c8cfdb" };
}

export function seedLabelFromInput(input: string): string {
  const cleaned = input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 14);
  return cleaned || "CUSTOM";
}

/** Map raw metres/second into a big, satisfying in-world "TH/s" readout. */
export function hashrate(speedMps: number): string {
  return (speedMps * 3.37 + 12.4).toFixed(1).padStart(5, "0");
}
