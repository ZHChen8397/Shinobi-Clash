/**
 * Centralized combat & sandbox keybinding profile.
 * Kept in a single data-driven structure so S2.2 can seamlessly plug in
 * user-customizable keybindings (with conflict detection & localStorage persistence)
 * alongside the classic pure-keyboard preset without refactoring scene input logic.
 */
export interface CombatKeybindProfile {
  /** Optional keyboard attack mirror alongside zero-latency right-click. */
  attackAlt: string;
  /** Ninjutsu slots 0..3 (default Q / W / E / R; slots 4..5 reserved for future expansion). */
  skillSlots: readonly string[];
  /** Stacked consumable item slots 0..4 (default Digit1..Digit5; active in S1.5+). */
  itemSlots: readonly string[];
}

export const DEFAULT_COMBAT_KEYBINDS: Readonly<CombatKeybindProfile> = Object.freeze({
  attackAlt: 'Space',
  skillSlots: Object.freeze(['KeyQ', 'KeyW', 'KeyE', 'KeyR']),
  itemSlots: Object.freeze(['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5']),
});

export interface SandboxKeybinds {
  toggleWeapon: string;
  toggleDebug: string;
  cycleDummyMode: string;
  toggleDummyFacing: string;
  triggerBlueDash: string;
  setupFaceoff: string;
  simulateHit: string;
  grantInfiniteSp: string;
  resetMatchKey: string;
}

export const DEFAULT_SANDBOX_KEYBINDS: Readonly<SandboxKeybinds> = Object.freeze({
  toggleWeapon: 'F2',
  toggleDebug: 'F3',
  cycleDummyMode: 'F4',
  toggleDummyFacing: 'F6',
  triggerBlueDash: 'F7',
  setupFaceoff: 'F8',
  simulateHit: 'F9',
  grantInfiniteSp: 'F10',
  resetMatchKey: 'KeyR', // Requires Shift+R so plain 'R' stays 100% free for Skill Slot 4
});
