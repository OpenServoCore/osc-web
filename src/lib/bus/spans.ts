// Register names to the reads that carry them, and the bytes back to values.
// Pure: no client, no clock, no React.

import type { Descriptor, Field, Health, Value } from "@openservocore/client";
import { dutyPercent } from "../control";
import { STATUS_UNSAVED, type StoreState } from "../store-state";
import {
  biasesFromTable,
  calibrationFromTable,
  calibrationStatus,
  gearClassFromTable,
  senseFromTable,
  type Biases,
  type Calibration,
  type CalibrationStatus,
  type GearClass,
  type ReadRegister,
  type Sense,
} from "../units";

/** A READ payload is at most 252 bytes (protocol sec 5.1). */
export const READ_MAX = 252;

export interface Span {
  addr: number;
  count: number;
}

/** The slice of a descriptor the scheduler plans and decodes through. */
export interface Layout {
  encode: Descriptor["encode"];
  decode: Descriptor["decode"];
  fields: readonly Field[];
}

export function field(fields: readonly Field[], name: string): Field {
  const f = fields.find((f) => f.name === name);
  if (f === undefined) throw new Error(`descriptor has no ${name}`);
  return f;
}

/** The field lies wholly inside the span. */
export function within(span: Span, f: Field): boolean {
  return f.addr >= span.addr && f.addr + f.width <= span.addr + span.count;
}

/** The one contiguous read covering every named register. */
export function span(fields: readonly Field[], names: readonly string[]): Span {
  let lo = Infinity;
  let hi = -Infinity;
  for (const name of names) {
    const f = field(fields, name);
    lo = Math.min(lo, f.addr);
    hi = Math.max(hi, f.addr + f.width);
  }
  return { addr: lo, count: hi - lo };
}

/**
 * The fewest reads covering `names`, fields in address order, each joined to
 * the span before it unless that would pass READ_MAX. Gaps are read through:
 * a byte costs a few microseconds, a second exchange a millisecond or more.
 * Fields already inside a `served` span get no span of their own.
 */
export function planSpans(
  fields: readonly Field[],
  names: readonly string[],
  served: readonly Span[] = [],
): Span[] {
  const picked = [...new Set(names)]
    .map((name) => field(fields, name))
    .filter((f) => !served.some((s) => within(s, f)))
    .sort((a, b) => a.addr - b.addr);
  const spans: Span[] = [];
  for (const f of picked) {
    const last = spans.at(-1);
    const end = f.addr + f.width;
    if (last !== undefined && end - last.addr <= READ_MAX) {
      last.count = Math.max(last.count, end - last.addr);
    } else {
      spans.push({ addr: f.addr, count: f.width });
    }
  }
  return spans;
}

/** Every field the read covered, decoded once through the descriptor's codec. */
export function decodeValues(layout: Layout, span: Span, bytes: Uint8Array): Map<string, Value> {
  const end = span.addr + Math.min(span.count, bytes.length);
  const values = new Map<string, Value>();
  for (const f of layout.fields) {
    if (f.addr < span.addr || f.addr + f.width > end) continue;
    const at = f.addr - span.addr;
    values.set(f.name, layout.decode(f.name, bytes.subarray(at, at + f.width)));
  }
  return values;
}

/** A numeric reader over decoded values; bools read as 0 or 1. */
export function readerOver(values: ReadonlyMap<string, Value>): ReadRegister {
  return (name) => {
    const v = values.get(name);
    if (v === undefined) throw new Error(`${name} outside the read`);
    if (v.kind === "bytes") throw new Error(`${name} is not a number`);
    return typeof v.value === "boolean" ? Number(v.value) : v.value;
  };
}

/** A register reader over the bytes one `span` read returned. */
export function decodeSpan(fields: readonly Field[], span: Span, bytes: Uint8Array): ReadRegister {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return (name) => {
    const f = field(fields, name);
    const at = f.addr - span.addr;
    if (at < 0 || at + f.width > bytes.byteLength) throw new Error(`${name} outside the read`);
    const signed = f.kind === "int";
    switch (f.width) {
      case 1:
        return signed ? view.getInt8(at) : view.getUint8(at);
      case 2:
        return signed ? view.getInt16(at, true) : view.getUint16(at, true);
      case 4:
        return signed ? view.getInt32(at, true) : view.getUint32(at, true);
      default:
        throw new Error(`${name} is not a number`);
    }
  };
}

/** CALIB pot, kinematics, sense, sense_ext and gear class: read once per servo. */
export const CONSTANT_REGISTERS: readonly string[] = [
  "raw_min",
  "raw_max",
  "angle_min_cdeg",
  "angle_max_cdeg",
  "gear_ratio_centi",
  "shunt_r_mohm",
  "shunt_gain_milli",
  "vdd_mv",
  "vmotor_div_top_ohm",
  "vmotor_div_bot_ohm",
  "vbus_div_top_ohm",
  "vbus_div_bot_ohm",
  "ntc_pullup_ohm",
  "ntc_r25_ohm",
  "ntc_beta",
  "vmotor_bias_nom_counts",
  "vmotor_bias_top_ohm",
  "vmotor_bias_bot_ohm",
  "gear_class",
];

/** TELEMETRY sensors the cards show, plus the biases their conversion needs. */
export const LIVE_REGISTERS: readonly string[] = [
  "pos",
  "current_raw",
  "vbus_raw",
  "ntc_raw",
  "current_bias_counts",
  "vmotor_bias_counts",
];

/** TELEMETRY-COMMON front, the fields `OscClient.health` reads as one block. */
export const HEALTH_REGISTERS: readonly string[] = [
  "fault_flags",
  "status_flags",
  "trim_steps",
  "crc_fail_count",
  "framing_drop_count",
];

/** The stored-state bits, and in TELEMETRY-MODE the latched fault kind and the modes the belt refuses. */
export const STORE_REGISTERS: readonly string[] = ["status_flags", "fault_code", "refused_modes"];

export interface Plan {
  fields: Field[];
  constants: Span;
  live: Span;
}

export function plan(fields: Field[]): Plan {
  return {
    fields,
    constants: span(fields, CONSTANT_REGISTERS),
    live: span(fields, LIVE_REGISTERS),
  };
}

export interface Constants {
  sense: Sense;
  calibration: Calibration;
  calibrated: CalibrationStatus;
  gearClass: GearClass;
}

export function constantsFrom(read: ReadRegister): Constants {
  const calibration = calibrationFromTable(read);
  return {
    sense: senseFromTable(read),
    calibration,
    calibrated: calibrationStatus(calibration),
    gearClass: gearClassFromTable(read),
  };
}

export interface Live {
  pos: number;
  current: number;
  vbusRaw: number;
  ntcRaw: number;
  biases: Biases;
}

export function liveFrom(read: ReadRegister): Live {
  return {
    pos: read("pos"),
    current: read("current_raw"),
    vbusRaw: read("vbus_raw"),
    ntcRaw: read("ntc_raw"),
    biases: biasesFromTable(read),
  };
}

export function healthFrom(read: ReadRegister): Health {
  return {
    faultFlags: read("fault_flags"),
    unsaved: (read("status_flags") & STATUS_UNSAVED) !== 0,
    trimSteps: read("trim_steps"),
    crcFailCount: read("crc_fail_count"),
    framingDropCount: read("framing_drop_count"),
  };
}

export function storeStateFrom(read: ReadRegister): StoreState {
  return {
    status: read("status_flags"),
    refused: read("refused_modes"),
    faultCode: read("fault_code"),
  };
}

export interface CardValues {
  constants: Constants;
  live: Live;
  health: Health;
  store: StoreState;
}

export interface Fault {
  name: string;
  /** What latched it, as the Health card says it. */
  cause: string;
}

/**
 * `fault_flags` bits (protocol sec 5.7 fault table, firmware
 * kernel/phases/loops/faults.rs), lowest bit first; bit 5 is unassigned.
 */
export const FAULTS: readonly (Fault | undefined)[] = [
  { name: "Overcurrent", cause: "the drive pulled more than its current limit." },
  { name: "Overheated", cause: "the winding estimate reached the cutoff." },
  { name: "Stall detected", cause: "holding current with no movement." },
  { name: "Position error", cause: "the servo stayed away from its goal for too long." },
  { name: "Sensor fault", cause: "the position readings jumped further than a step can." },
  undefined,
  {
    name: "Closed loop refused",
    cause: "Ke, the current cap or the speed ceiling is unset.",
  },
  { name: "Bus dead-man", cause: "no instruction reached the servo within its dead-man time." },
];

/** Every latched fault's name, lowest bit first; undefined while any set bit has none. */
export function faultNames(faultFlags: number): string[] | undefined {
  const names: string[] = [];
  for (let bit = 0; bit < FAULTS.length; bit++) {
    if ((faultFlags & (1 << bit)) === 0) continue;
    const fault = FAULTS[bit];
    if (fault === undefined) return undefined;
    names.push(fault.name);
  }
  return faultFlags >> FAULTS.length === 0 ? names : undefined;
}

export function faultText(faultFlags: number): string | undefined {
  const set = FAULTS.flatMap((fault, bit) =>
    fault !== undefined && (faultFlags & (1 << bit)) !== 0 ? [fault.name] : [],
  );
  if (set.length === 0) return faultFlags === 0 ? undefined : `Fault 0x${faultFlags.toString(16)}`;
  return set.join(", ");
}

/** `limit_flags` bits (firmware kernel/limits.rs), lowest bit first. */
const LIMITS: readonly string[] = [
  "Current limit",
  "Stall yield",
  "End stop",
  "Stall permit",
  "Speed fold",
  "Limit unset",
  "Rail fold",
  "Goal current",
];

export function limitText(limitFlags: number): string {
  const set = LIMITS.filter((_, bit) => (limitFlags & (1 << bit)) !== 0);
  if (set.length === 0) return limitFlags === 0 ? "None" : `Limit 0x${limitFlags.toString(16)}`;
  return set.join(", ");
}

/** `window_floor_q15` as percent of full duty; 0 until the firmware publishes it. */
export function windowFloorText(q15: number): string {
  return q15 === 0 ? "Not reported" : `${dutyPercent(q15).toFixed(1)} %`;
}
