import type { Health } from "@openservocore/client";
import { FAULTS, faultNames } from "./bus/spans";
import { FAULT_CONFIG_BIT, refusal, type StoreState } from "./store-state";

export type Level = "fault" | "ok";

export interface Statement {
  level: Level;
  text: string;
}

/**
 * Every latched fault clears the same way: the torque_enable 0->1 edge is the
 * only ack, and until it comes the motor stays off (firmware kernel/faults.rs).
 */
const CLEAR = "The motor stays off until torque is switched off and on again.";

/** The latched faults in brackets after the claim, or the bare claim while one has no name. */
function latched(faultFlags: number): string {
  const names = faultNames(faultFlags);
  if (names === undefined || names.length === 0) return "a fault is latched";
  const shown = names.map((n) => n.charAt(0).toLowerCase() + n.slice(1)).join(", ");
  return `${names.length === 1 ? "a fault is" : "faults are"} latched (${shown})`;
}

/**
 * The Live page's line under the torque switch. A motion fault re-latches the
 * moment torque returns if the goal still drives into the stop; the config
 * fault is about the servo's constants, not where it is.
 */
export function latchedLine(faultFlags: number, goalAtStop: boolean): string {
  const motion = (faultFlags & ~(1 << FAULT_CONFIG_BIT)) !== 0;
  const head = `Motor is off: ${latched(faultFlags)}.`;
  return motion && goalAtStop
    ? `${head} Move the goal away from the stop, then switch torque off and on.`
    : `${head} Switch torque off and on to clear it.`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The config fault names the constant the belt refused on, not just that it did. */
function faultLine(bit: number, store: StoreState | undefined): string {
  const reason = store === undefined ? undefined : refusal("Position", store);
  if (bit === FAULT_CONFIG_BIT && reason !== undefined) return reason;
  const fault = FAULTS[bit];
  return fault === undefined ? `Unknown fault, bit ${bit}.` : `${fault.name}: ${fault.cause}`;
}

/** The latched faults, lowest bit first, else the all-clear; unsaved changes are the stored-state banner's. */
export function statements(h: Health, store?: StoreState): Statement[] {
  const out: Statement[] = [];
  for (let bit = 0; bit < 8; bit++) {
    if ((h.faultFlags & (1 << bit)) === 0) continue;
    out.push({ level: "fault", text: `${faultLine(bit, store)} ${CLEAR}` });
  }
  if (h.faultFlags === 0) out.push({ level: "ok", text: "No faults." });
  return out;
}

export function trimLine(h: Health): string {
  const sign = h.trimSteps > 0 ? "+" : "";
  const unit = Math.abs(h.trimSteps) === 1 ? "step" : "steps";
  return `Clock trim ${sign}${h.trimSteps} ${unit}`;
}

export function countersLine(h: Health): string {
  return `${plural(h.crcFailCount, "CRC error")}, ${plural(h.framingDropCount, "dropped frame")}`;
}
