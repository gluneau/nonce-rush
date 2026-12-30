/**
 * Protocol Draft — "Pick One of Three" + tag-based Synergy.
 * Pure data + deterministic offer generation; the simulation applies the effects.
 */
import { Rng } from "./rng";

export type PerkId =
  | "wide_vault"
  | "gap_glider"
  | "overclock"
  | "fee_sniper"
  | "magnet_hash"
  | "lightning_link"
  | "cold_storage"
  | "insure_pot"
  | "perfect_focus";

export type PerkTag = "AIR" | "SPEED" | "RISK" | "LOOT" | "CHAIN" | "SAFE" | "BANK" | "SKILL";

export interface SynergyDef {
  with: PerkId;
  name: string;
  text: string;
}

export interface PerkDef {
  id: PerkId;
  name: string;
  glyph: string;
  primary: PerkTag;
  tags: PerkTag[];
  description: string;
  synergies: SynergyDef[];
}

export const PERKS: Record<PerkId, PerkDef> = {
  wide_vault: {
    id: "wide_vault",
    name: "Wide Vault",
    glyph: "⌃",
    primary: "AIR",
    tags: ["AIR"],
    description: "Perfect Vault window +35 ms. Perfect vault bonuses ×1.5.",
    synergies: [{ with: "perfect_focus", name: "Apex Loop", text: "Perfect vaults also refill Sync by 1.0 s and add +10 Ion." }],
  },
  gap_glider: {
    id: "gap_glider",
    name: "Gap Glider",
    glyph: "⇥",
    primary: "AIR",
    tags: ["AIR", "SPEED"],
    description: "Airborne speed +10%. Clearing a gap adds +120 unconfirmed and +0.15 s Sync.",
    synergies: [{ with: "overclock", name: "Afterburner", text: "Airborne speed becomes +18%. Gap clears add +0.2 s Sync." }],
  },
  overclock: {
    id: "overclock",
    name: "Overclock",
    glyph: "⚡",
    primary: "SPEED",
    tags: ["SPEED", "RISK"],
    description: "+10% run speed. Sats add +25% more unconfirmed.",
    synergies: [
      { with: "gap_glider", name: "Afterburner", text: "Airborne speed becomes +18%. Gap clears add +0.2 s Sync." },
      { with: "fee_sniper", name: "Max Extract", text: "Boost pads instantly refill your Dash cooldown." },
    ],
  },
  fee_sniper: {
    id: "fee_sniper",
    name: "Fee Sniper",
    glyph: "◎",
    primary: "RISK",
    tags: ["RISK", "LOOT"],
    description: "High-fee packets and Ion Vaults add +50% more unconfirmed.",
    synergies: [
      { with: "magnet_hash", name: "Golden Pull", text: "High-fee packets vacuum nearby sats straight into your pot." },
      { with: "overclock", name: "Max Extract", text: "Boost pads instantly refill your Dash cooldown." },
    ],
  },
  magnet_hash: {
    id: "magnet_hash",
    name: "Magnetic Hash",
    glyph: "◉",
    primary: "LOOT",
    tags: ["LOOT", "CHAIN"],
    description: "+50% pickup reach for sats and chests. Chests add +10 extra Ion.",
    synergies: [
      { with: "lightning_link", name: "Hash Storm", text: "Lightning Link zaps every 3rd sat and can chain up to 3 sats." },
      { with: "fee_sniper", name: "Golden Pull", text: "High-fee packets vacuum nearby sats straight into your pot." },
    ],
  },
  lightning_link: {
    id: "lightning_link",
    name: "Lightning Link",
    glyph: "ϟ",
    primary: "CHAIN",
    tags: ["CHAIN", "LOOT"],
    description: "Every 4th sat zaps up to 2 nearby sats into your pot and Sync.",
    synergies: [
      { with: "magnet_hash", name: "Hash Storm", text: "Zap every 3rd sat and chain up to 3 sats." },
      { with: "perfect_focus", name: "Feedback Loop", text: "Each zapped sat adds +0.15 s to your Sync timer." },
    ],
  },
  cold_storage: {
    id: "cold_storage",
    name: "Cold Storage",
    glyph: "⬡",
    primary: "SAFE",
    tags: ["SAFE", "BANK"],
    description: "Gain a one-hit Shield. It absorbs any hazard or gap and protects your pot.",
    synergies: [{ with: "insure_pot", name: "Escrow", text: "When your Shield breaks, automatically bank your whole pot safely." }],
  },
  insure_pot: {
    id: "insure_pot",
    name: "Insured Vault",
    glyph: "▣",
    primary: "BANK",
    tags: ["BANK", "SAFE"],
    description: "Manual banking pays +15% bonus. Your first bank each run adds +15 Ion.",
    synergies: [{ with: "cold_storage", name: "Escrow", text: "When your Shield breaks, automatically bank your whole pot safely." }],
  },
  perfect_focus: {
    id: "perfect_focus",
    name: "Perfect Focus",
    glyph: "✧",
    primary: "SKILL",
    tags: ["SKILL", "AIR"],
    description: "Perfect windows +30 ms. All Perfect bonuses ×1.5.",
    synergies: [
      { with: "wide_vault", name: "Apex Loop", text: "Perfect vaults also refill Sync by 1.0 s and add +10 Ion." },
      { with: "lightning_link", name: "Feedback Loop", text: "Each zapped sat adds +0.15 s to your Sync timer." },
    ],
  },
};

export const PERK_ORDER: PerkId[] = [
  "wide_vault",
  "gap_glider",
  "overclock",
  "fee_sniper",
  "magnet_hash",
  "lightning_link",
  "cold_storage",
  "insure_pot",
  "perfect_focus",
];

/**
 * Deterministic 3-card offer for a draft stop. Never returns three cards with the
 * same primary tag, avoids owned perks, and respects "one of each" category mix where possible.
 */
export function getDraftOffers(seedU32: number, draftIndex: number, owned: PerkId[]): PerkId[] {
  const rng = new Rng((seedU32 ^ Math.imul(draftIndex + 1, 0x9e3779b1)) >>> 1);
  const available = rng.shuffle(PERK_ORDER.filter((id) => !owned.includes(id)));
  if (available.length <= 3) return available.slice(0, 3);
  const picked: PerkId[] = [];
  const usedPrimary = new Set<PerkTag>();
  // First pass: pick cards with unique primary tags.
  for (const id of available) {
    const def = PERKS[id];
    if (usedPrimary.has(def.primary)) continue;
    picked.push(id);
    usedPrimary.add(def.primary);
    if (picked.length === 3) break;
  }
  // Fill from remaining if fewer than 3 distinct-primary cards exist.
  for (const id of available) {
    if (picked.length >= 3) break;
    if (!picked.includes(id)) picked.push(id);
  }
  // Present the three cards in a random order so the "best" isn't always on the left.
  return rng.shuffle(picked.slice(0, 3));
}

/** Safe deterministic pick for attract/debug autopilot and "quick resume" tests. */
export function autoPickOffer(offers: PerkId[]): PerkId {
  return offers[0] ?? "wide_vault";
}

export function synergyLabelForOffer(offer: PerkId, owned: PerkId[]): { name: string; text: string; active: boolean } | null {
  const def = PERKS[offer];
  if (!def.synergies.length) return null;
  // Prefer a synergy that is already active with an owned perk.
  const active = def.synergies.find((s) => owned.includes(s.with));
  if (active) return { ...active, active: true };
  const first = def.synergies[0];
  return { name: first.name, text: first.text, active: false };
}
