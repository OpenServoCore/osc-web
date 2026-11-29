import type { Descriptor, Field, Value } from "@openservocore/client";
import { limitText, windowFloorText } from "./bus/spans";
import { SOFT_LIMITS, softLimitsFromTable, softLimitsOff } from "./control";
import { fieldKind, formatValue, type EditValue, type FieldKind } from "./edit";
import { formatQuantity, hexAddr } from "./format";
import {
  accelDegPerS2,
  calibrationStatus,
  DISPLAY,
  velocityDegPerS,
  type Calibration,
  type ReadRegister,
} from "./units";

export type TabName =
  | "Who it is"
  | "Now"
  | "Command"
  | "How it talks"
  | "Settings"
  | "Calibration"
  | "Read profiles"
  | "Burst";

export type Link = "connection" | "servo";

export interface Row {
  field: Field;
  label: string;
  hint?: string;
  kind: FieldKind;
  editable: boolean;
  link?: Link;
  blob: boolean;
}

export interface Group {
  /** Unique across tabs: two tabs may hold groups of one label. */
  key: string;
  label: string;
  help: boolean;
  expanded: boolean;
  rows: Row[];
}

export interface Tab {
  name: TabName;
  /** Read on a slow subscription, not once on arrival. */
  live: boolean;
  groups: Group[];
}

export interface TableModel {
  tabs: Tab[];
}

export interface SearchEntry {
  label: string;
  name: string;
  tab: TabName;
  group: string;
  addr: number;
}

export const SEARCH_LIMIT = 20;

interface GroupSpec {
  label: string;
  help?: true;
  collapsed?: true;
  link?: Link;
  /**
   * The first field of each firmware block (regions/*.rs) the group holds,
   * or of the group itself where it starts inside a block.
   */
  blocks: readonly string[];
}

interface TabSpec {
  name: TabName;
  live?: true;
  groups: readonly GroupSpec[];
}

const WHO: GroupSpec = { label: "Who it is", blocks: ["model_number"] };

const TABS: readonly TabSpec[] = [
  { name: "Who it is", groups: [WHO] },
  {
    name: "Now",
    live: true,
    groups: [
      { label: "Status", blocks: ["fault_flags"] },
      { label: "State", blocks: ["mode_active"] },
      { label: "Estimates", blocks: ["theta_hat_q16"] },
      { label: "Every tick", blocks: ["pos"] },
      { label: "References", blocks: ["current_bias_counts"] },
      { label: "Chip health", blocks: ["tick_load_mean_q15"] },
      { label: "Bench", blocks: ["bench_omega_ref_q16"] },
    ],
  },
  {
    name: "Command",
    live: true,
    groups: [
      { label: "Drive", blocks: ["torque_enable"] },
      { label: "Position table", collapsed: true, blocks: ["pos_lut_page"] },
      { label: "Telemetry stream", blocks: ["tel_chunk0_addr"] },
      { label: "Burst capture", blocks: ["burst_duty_q15"] },
      { label: "Bench", blocks: ["bench_lamp_ticks", "bench_inject_accel_q88"] },
    ],
  },
  { name: "How it talks", groups: [{ label: "How it talks", blocks: ["id"] }] },
  {
    name: "Settings",
    groups: [
      { label: "Travel", blocks: ["pos_min_phys_counts", "pos_min_soft_counts"] },
      { label: "Drive", blocks: ["drive_polarity"] },
      {
        label: "Protection",
        help: true,
        blocks: ["current_limit_counts", "rail_fold_q8", "cutoff_cc"],
      },
      { label: "Motion", blocks: ["speed_ceiling_cps"] },
      // The observer gains close the same loops the PI gains do.
      {
        label: "Tuning",
        help: true,
        collapsed: true,
        blocks: ["p_kp_q88", "v_kp_q88", "i_kp_q88", "l1_q016"],
      },
    ],
  },
  {
    name: "Calibration",
    groups: [
      { label: "Motor", help: true, collapsed: true, blocks: ["r_q12"] },
      { label: "Thermal model", blocks: ["th_rise_q016"] },
      { label: "Position sensor", link: "servo", blocks: ["raw_min", "angle_min_cdeg"] },
      { label: "Gear", blocks: ["gear_ratio_centi", "gear_class"] },
      { label: "ADC", blocks: ["adc_wide_mid_q4"] },
      {
        label: "Board facts",
        blocks: [
          "ntc_site",
          "ntc_pullup_ohm",
          "vdd_mv",
          "shunt_r_mohm",
          "vbus_div_top_ohm",
          "tick_hz",
          "i_settle_start_ticks",
        ],
      },
    ],
  },
  { name: "Read profiles", groups: [{ label: "Read profiles", blocks: ["profile_words"] }] },
  { name: "Burst", live: true, groups: [{ label: "Burst capture", blocks: ["burst_page_echo"] }] },
];

const LINKS: ReadonlyMap<string, Link> = new Map([
  ["id", "servo"],
  ["baud_rate_idx", "connection"],
  ["gear_ratio_centi", "servo"],
]);

const UNITS: ReadonlyMap<string, string> = new Map([
  ["uvs_per_rad", "µV.s/rad"],
  ["counts_per_a", "counts/A"],
  ["counts", "counts"],
  ["cps", "counts/s"],
  ["cdeg", "0.01°"],
  ["centi", "×0.01"],
  ["cc", "0.01 °C"],
  ["mohm", "mΩ"],
  ["ohm", "Ω"],
  ["milli", "×0.001"],
  ["mv", "mV"],
  ["us", "µs"],
  ["ms", "ms"],
  ["hz", "Hz"],
  ["ticks", "ticks"],
  ["raw", "raw counts"],
  ["q88", "Q8.8"],
  ["q412", "Q4.12"],
  ["q610", "Q6.10"],
  ["q15", "Q15"],
  ["q016", "Q0.16"],
  ["q12", "Q4.12"],
  ["q313", "Q3.13"],
  ["q16", "Q16"],
]);

/** Registers read as text; the text carries any unit, so the name's suffix hint is dropped. */
const TEXT: ReadonlyMap<string, (value: number) => string> = new Map([
  ["limit_flags", limitText],
  ["window_floor_q15", windowFloorText],
]);

const speed = (v: number, cal: Calibration): string =>
  formatQuantity(Math.abs(velocityDegPerS(v, cal)), DISPLAY.velocity);

/** Registers that read in real units through a usable calibration; the raw value stays beside them. */
const REAL: ReadonlyMap<string, (counts: number, cal: Calibration) => string> = new Map([
  // limits are magnitudes: a descending angle map must not sign them
  ["speed_ceiling_cps", speed],
  ["velocity_limit_cps", speed],
  [
    "accel_limit_q88",
    (v, cal) => formatQuantity(Math.abs(accelDegPerS2(v, cal)), DISPLAY.acceleration),
  ],
]);

export function realValue(
  row: Row,
  value: EditValue,
  cal: Calibration | undefined,
): string | undefined {
  const convert = REAL.get(row.field.name);
  if (convert === undefined || cal === undefined || typeof value !== "number") return undefined;
  return calibrationStatus(cal).valid ? convert(value, cal) : undefined;
}

export function labelParts(name: string): { label: string; hint?: string } {
  let suffix = "";
  for (const key of UNITS.keys()) {
    if (key.length > suffix.length && name.endsWith(`_${key}`)) suffix = key;
  }
  const hint = UNITS.get(suffix);
  const stem = hint === undefined ? name : name.slice(0, -suffix.length - 1);
  const words = stem.replaceAll("_", " ");
  const label = words.charAt(0).toUpperCase() + words.slice(1);
  return hint === undefined ? { label } : { label, hint };
}

interface Slot {
  start: number;
  spec: GroupSpec;
}

// A block runs to the next block's start, so a region's reserved tail follows
// the block in front of it and every address has a home.
function slots(fields: readonly Field[]): Slot[] {
  const addrs = new Map(fields.map((field) => [field.name, field.addr]));
  return TABS.flatMap((tab) =>
    tab.groups.flatMap((spec) =>
      spec.blocks.map((name) => {
        const start = addrs.get(name);
        if (start === undefined) throw new Error(`descriptor has no ${name}`);
        return { start, spec };
      }),
    ),
  ).sort((a, b) => a.start - b.start);
}

function locate(at: readonly Slot[], addr: number): GroupSpec {
  return at.reduce((hit, slot) => (slot.start <= addr ? slot.spec : hit), WHO);
}

function toRow(field: Field, spec: GroupSpec): Row {
  const link = spec.link ?? LINKS.get(field.name);
  const { label, hint } = labelParts(field.name);
  return {
    field,
    label,
    ...(hint !== undefined && !TEXT.has(field.name) && { hint }),
    kind: fieldKind(field),
    editable: field.access === "rw" && link === undefined,
    ...(link !== undefined && { link }),
    blob: field.kind === "bytes",
  };
}

export function groupKey(tab: TabName, label: string): string {
  return `${tab} / ${label}`;
}

export function buildTable(descriptor: Pick<Descriptor, "fields">): TableModel {
  const fields = [...descriptor.fields()].sort((a, b) => a.addr - b.addr);
  const at = slots(fields);
  const owner = new Map(fields.map((field) => [field, locate(at, field.addr)]));
  const tabs = TABS.map((tab) => ({
    name: tab.name,
    live: tab.live === true,
    groups: tab.groups.map((spec) => ({
      key: groupKey(tab.name, spec.label),
      label: spec.label,
      help: spec.help === true,
      expanded: spec.collapsed !== true,
      rows: fields.filter((field) => owner.get(field) === spec).map((field) => toRow(field, spec)),
    })),
  }));
  return { tabs };
}

export type Values = ReadonlyMap<string, EditValue>;

/** A read's decoded registers as the values the rows show and edit. */
export function editValues(values: ReadonlyMap<string, Value>): Values {
  const rows = new Map<string, EditValue>();
  for (const [name, value] of values) rows.set(name, value.value);
  return rows;
}

/** The rows' numeric values by name; throws for a register they do not hold as a number. */
export function numberReader(values: Values): ReadRegister {
  return (name) => {
    const v = values.get(name);
    if (typeof v !== "number") throw new Error(`no number for ${name}`);
    return v;
  };
}

/** Whether the soft limits are off, where the values hold both. */
export function softLimitsState(values: Values): { off: boolean } | undefined {
  if (!SOFT_LIMITS.every((n) => typeof values.get(n) === "number")) return undefined;
  return { off: softLimitsOff(softLimitsFromTable(numberReader(values))) };
}

export function summarizeBlob(bytes: Uint8Array): string {
  const size = `${bytes.length} byte${bytes.length === 1 ? "" : "s"}`;
  if (bytes.length === 0) return size;
  const head = Array.from(bytes.subarray(0, 4), (b) => b.toString(16).padStart(2, "0")).join(" ");
  return `${size}, ${head}${bytes.length > 4 ? " .." : ""}`;
}

export function formatRow(row: Row, value: EditValue): string {
  const text = TEXT.get(row.field.name);
  if (text !== undefined && typeof value === "number") return text(value);
  return row.blob && value instanceof Uint8Array
    ? summarizeBlob(value)
    : formatValue(row.kind, value);
}

export function searchIndex(model: TableModel): SearchEntry[] {
  return model.tabs.flatMap((tab) =>
    tab.groups.flatMap((group) =>
      group.rows.map((row) => ({
        label: row.label,
        name: row.field.name,
        tab: tab.name,
        group: group.label,
        addr: row.field.addr,
      })),
    ),
  );
}

export function matchRows(index: readonly SearchEntry[], query: string): SearchEntry[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const hits: SearchEntry[] = [];
  for (const entry of index) {
    const hex = hexAddr(entry.addr);
    if (
      entry.label.toLowerCase().includes(q) ||
      entry.name.toLowerCase().includes(q) ||
      hex === q ||
      hex.slice(2) === q
    ) {
      hits.push(entry);
      if (hits.length === SEARCH_LIMIT) break;
    }
  }
  return hits;
}
