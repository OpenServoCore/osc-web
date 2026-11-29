import type { Field, Value, Variant } from "@openservocore/client";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  buildTable,
  editValues,
  formatRow,
  labelParts,
  matchRows,
  numberReader,
  realValue,
  searchIndex,
  softLimitsState,
  summarizeBlob,
  SEARCH_LIMIT,
  type Row,
  type TabName,
} from "./table-model";

interface RawDescriptor {
  fields: (Omit<Field, "variants"> & { variants?: Variant[] })[];
}

const raw = JSON.parse(
  readFileSync(
    new URL("../../../open-servo-core/descriptors/osc-servo/0.1.json", import.meta.url),
    "utf8",
  ),
) as RawDescriptor;
const fields: Field[] = raw.fields.map((f) => ({ ...f, variants: f.variants ?? [] }));

const model = buildTable({ fields: () => fields });

function rowOf(name: string): Row {
  for (const tab of model.tabs)
    for (const group of tab.groups)
      for (const row of group.rows) if (row.field.name === name) return row;
  throw new Error(`no row ${name}`);
}

function placement(name: string): [TabName, string] {
  for (const tab of model.tabs)
    for (const group of tab.groups)
      if (group.rows.some((r) => r.field.name === name)) return [tab.name, group.label];
  throw new Error(`no row ${name}`);
}

describe("buildTable", () => {
  test("four tabs with the spec's groups in order", () => {
    expect(model.tabs.map((t) => t.name)).toEqual([
      "Settings",
      "Calibration",
      "Board",
      "Live values",
    ]);
    expect(model.tabs.map((t) => t.groups.map((g) => g.label))).toEqual([
      ["Identity and bus", "Motion limits", "Control loops", "Safety", "Thermal"],
      ["Calibration"],
      ["Board constants", "Motor model"],
      [
        "Status",
        "Health",
        "Estimates",
        "Raw samples",
        "Commands",
        "Position table window",
        "Profile/capture",
      ],
    ]);
  });

  test("every field lands in exactly one row, in address order within a group", () => {
    const rows = model.tabs.flatMap((t) => t.groups.flatMap((g) => g.rows));
    expect(rows).toHaveLength(fields.length);
    expect(new Set(rows.map((r) => r.field.addr)).size).toBe(fields.length);
    for (const group of model.tabs.flatMap((t) => t.groups)) {
      const addrs = group.rows.map((r) => r.field.addr);
      expect(addrs).toEqual([...addrs].sort((a, b) => a - b));
    }
  });

  test("a block whose first field the descriptor lacks fails by name", () => {
    const lacking = fields.filter((f) => f.name !== "theta_hat_q16");
    expect(() => buildTable({ fields: () => lacking })).toThrow("descriptor has no theta_hat_q16");
  });

  test("help only on the five groups the spec allows", () => {
    const withHelp = model.tabs.flatMap((t) => t.groups.filter((g) => g.help).map((g) => g.label));
    expect(withHelp).toEqual([
      "Control loops",
      "Safety",
      "Thermal",
      "Motor model",
      "Profile/capture",
    ]);
  });

  test("collapsed by default where the spec says so", () => {
    const collapsed = model.tabs.flatMap((t) =>
      t.groups.filter((g) => !g.expanded).map((g) => g.label),
    );
    expect(collapsed).toEqual([
      "Identity and bus",
      "Control loops",
      "Thermal",
      "Motor model",
      "Position table window",
      "Profile/capture",
    ]);
  });

  test("settings follow the config blocks", () => {
    expect(placement("model_number")).toEqual(["Settings", "Identity and bus"]);
    expect(placement("response_deadline_us")).toEqual(["Settings", "Identity and bus"]);
    expect(placement("pos_max_soft_counts")).toEqual(["Settings", "Motion limits"]);
    expect(placement("i_kp_q88")).toEqual(["Settings", "Control loops"]);
    expect(placement("j_ff_q88")).toEqual(["Settings", "Control loops"]);
    expect(placement("speed_ceiling_cps")).toEqual(["Settings", "Control loops"]);
    expect(placement("velocity_limit_cps")).toEqual(["Settings", "Control loops"]);
    expect(placement("accel_limit_q88")).toEqual(["Settings", "Control loops"]);
    expect(placement("l1_q016")).toEqual(["Settings", "Control loops"]);
    expect(placement("pot_steady_counts_per_a")).toEqual(["Settings", "Control loops"]);
    expect(placement("pot_fast_counts_per_a")).toEqual(["Settings", "Control loops"]);
    expect(rowOf("pot_steady_counts_per_a").editable).toBe(true);
    expect(rowOf("pot_fast_counts_per_a").editable).toBe(true);
    expect(placement("pos_error_time_ticks")).toEqual(["Settings", "Safety"]);
    expect(placement("current_limit_counts")).toEqual(["Settings", "Safety"]);
    expect(placement("thermal_tau_s")).toEqual(["Settings", "Safety"]);
    expect(placement("openloop_zero_brake")).toEqual(["Settings", "Safety"]);
    expect(placement("pos_error_counts")).toEqual(["Settings", "Safety"]);
    expect(placement("sensor_bad_count")).toEqual(["Settings", "Safety"]);
    expect(placement("cutoff_cc")).toEqual(["Settings", "Thermal"]);
    expect(placement("thermal_tau2_s")).toEqual(["Settings", "Thermal"]);
  });

  test("id and baud are read-only with links; the deadline is editable", () => {
    expect(rowOf("id")).toMatchObject({ editable: false, link: "servo" });
    expect(rowOf("baud_rate_idx")).toMatchObject({ editable: false, link: "connection" });
    expect(rowOf("response_deadline_us")).toMatchObject({ editable: true });
    expect(rowOf("response_deadline_us").link).toBeUndefined();
    expect(rowOf("model_number")).toMatchObject({ editable: false });
    expect(rowOf("model_number").link).toBeUndefined();
  });

  test("calibration is the five host-facing rows, read-only with a servo link", () => {
    const [group] = model.tabs[1]?.groups ?? [];
    expect(group?.rows.map((r) => r.field.name)).toEqual([
      "raw_min",
      "raw_max",
      "angle_min_cdeg",
      "angle_max_cdeg",
      "gear_ratio_centi",
    ]);
    for (const row of group?.rows ?? []) {
      expect(row.editable).toBe(false);
      expect(row.link).toBe("servo");
    }
  });

  test("board facts and the motor model", () => {
    expect(placement("shunt_r_mohm")).toEqual(["Board", "Board constants"]);
    expect(placement("v_window_min_ticks")).toEqual(["Board", "Board constants"]);
    expect(placement("ntc_beta")).toEqual(["Board", "Board constants"]);
    expect(placement("th_rise_q016")).toEqual(["Board", "Board constants"]);
    expect(placement("vmotor_bias_nom_counts")).toEqual(["Board", "Board constants"]);
    expect(rowOf("shunt_r_mohm").editable).toBe(false);
    expect(rowOf("vdd_mv").editable).toBe(true);
    expect(placement("r_q12")).toEqual(["Board", "Motor model"]);
    expect(placement("r_brush_q12")).toEqual(["Board", "Motor model"]);
    expect(placement("brush_cps")).toEqual(["Board", "Motor model"]);
    expect(placement("g_window_q016")).toEqual(["Board", "Motor model"]);
    expect(placement("ke_uvs_per_rad")).toEqual(["Board", "Motor model"]);
    expect(placement("ke_vpc_q412")).toEqual(["Board", "Motor model"]);
    expect(rowOf("r_brush_q12").editable).toBe(true);
    expect(rowOf("brush_cps").editable).toBe(true);
    expect(rowOf("g_window_q016").editable).toBe(true);
  });

  test("live values follow the telemetry, control, profile and burst blocks", () => {
    expect(placement("fault_flags")).toEqual(["Live values", "Status"]);
    expect(placement("trim_steps")).toEqual(["Live values", "Status"]);
    expect(placement("framing_drop_count")).toEqual(["Live values", "Status"]);
    expect(placement("fault_code")).toEqual(["Live values", "Status"]);
    expect(placement("limit_flags")).toEqual(["Live values", "Status"]);
    expect(rowOf("limit_flags").editable).toBe(false);
    expect(placement("window_floor_q15")).toEqual(["Live values", "Status"]);
    expect(rowOf("window_floor_q15")).toMatchObject({ label: "Window floor", editable: false });
    expect(rowOf("window_floor_q15").hint).toBeUndefined();
    expect(placement("theta_hat_q16")).toEqual(["Live values", "Estimates"]);
    expect(placement("sample_tick")).toEqual(["Live values", "Raw samples"]);
    expect(placement("vbus_counts")).toEqual(["Live values", "Estimates"]);
    expect(placement("pos")).toEqual(["Live values", "Raw samples"]);
    expect(placement("vmotor_bias_counts")).toEqual(["Live values", "Raw samples"]);
    expect(placement("vref_raw")).toEqual(["Live values", "Raw samples"]);
    expect(placement("tel_chunk0_addr")).toEqual(["Live values", "Commands"]);
    expect(placement("tel_count")).toEqual(["Live values", "Commands"]);
    expect(rowOf("tel_count").editable).toBe(true);
    expect(placement("tick_load_mean_q15")).toEqual(["Live values", "Health"]);
    expect(placement("write_late_count")).toEqual(["Live values", "Health"]);
    expect(placement("stack_free_min")).toEqual(["Live values", "Health"]);
    expect(placement("window_v_floor_q15")).toEqual(["Live values", "Health"]);
    expect(placement("t_ntc_cc")).toEqual(["Live values", "Health"]);
    expect(placement("therm_flags")).toEqual(["Live values", "Health"]);
    expect(rowOf("tick_load_mean_q15").editable).toBe(false);
    expect(rowOf("tel_drop_count").editable).toBe(true);
    expect(rowOf("write_late_count").editable).toBe(true);
    expect(placement("torque_enable")).toEqual(["Live values", "Commands"]);
    expect(placement("goal_position")).toEqual(["Live values", "Commands"]);
    expect(placement("burst_chans")).toEqual(["Live values", "Commands"]);
    expect(placement("pos_lut_cmd")).toEqual(["Live values", "Position table window"]);
    expect(placement("pos_lut_state")).toEqual(["Live values", "Position table window"]);
    expect(rowOf("pos_lut_cmd").editable).toBe(true);
    expect(rowOf("pos_lut_points")).toMatchObject({ blob: true, editable: true });
    expect(rowOf("pos_lut_state").editable).toBe(false);
    expect(placement("profile_words")).toEqual(["Live values", "Profile/capture"]);
    expect(placement("burst_page_echo")).toEqual(["Live values", "Profile/capture"]);
    expect(placement("burst_frame_len")).toEqual(["Live values", "Profile/capture"]);
    expect(rowOf("goal_position").editable).toBe(true);
    expect(rowOf("pos").editable).toBe(false);
    expect(rowOf("profile_words")).toMatchObject({ blob: true, editable: true });
    expect(rowOf("burst_samples")).toMatchObject({ blob: true, editable: false });
  });

  test("rows carry the field kind", () => {
    expect(rowOf("mode").kind).toMatchObject({ kind: "enum" });
    expect(rowOf("torque_enable").kind).toEqual({ kind: "bool" });
    expect(rowOf("goal_position").kind).toMatchObject({ kind: "number", signed: true, width: 4 });
    expect(rowOf("pos_lut_points").kind).toEqual({ kind: "raw", width: 64 });
  });
});

describe("labelParts", () => {
  test("splits a unit suffix into the hint", () => {
    expect(labelParts("pos_min_phys_counts")).toEqual({ label: "Pos min phys", hint: "counts" });
    expect(labelParts("velocity_limit_cps")).toEqual({
      label: "Velocity limit",
      hint: "counts/s",
    });
    expect(labelParts("i_kp_q88")).toEqual({ label: "I kp", hint: "Q8.8" });
    expect(labelParts("l1_q016")).toEqual({ label: "L1", hint: "Q0.16" });
    expect(labelParts("duty_max_q15")).toEqual({ label: "Duty max", hint: "Q15" });
    expect(labelParts("cutoff_cc")).toEqual({ label: "Cutoff", hint: "0.01 °C" });
    expect(labelParts("angle_min_cdeg")).toEqual({ label: "Angle min", hint: "0.01°" });
    expect(labelParts("vdd_mv")).toEqual({ label: "Vdd", hint: "mV" });
    expect(labelParts("response_deadline_us")).toEqual({
      label: "Response deadline",
      hint: "µs",
    });
    expect(labelParts("ke_uvs_per_rad")).toEqual({ label: "Ke", hint: "µV.s/rad" });
    expect(labelParts("recip_ke_q610")).toEqual({ label: "Recip ke", hint: "Q6.10" });
    expect(labelParts("ke_vpc_q412")).toEqual({ label: "Ke vpc", hint: "Q4.12" });
    expect(labelParts("omega_hat_q16")).toEqual({ label: "Omega hat", hint: "Q16" });
    expect(labelParts("pot_steady_counts_per_a")).toEqual({
      label: "Pot steady",
      hint: "counts/A",
    });
    expect(labelParts("vbus_raw")).toEqual({ label: "Vbus", hint: "raw counts" });
    expect(labelParts("shunt_r_mohm")).toEqual({ label: "Shunt r", hint: "mΩ" });
  });

  test("leaves names without a unit suffix whole", () => {
    expect(labelParts("mode")).toEqual({ label: "Mode" });
    expect(labelParts("raw_min")).toEqual({ label: "Raw min" });
    expect(labelParts("fault_flags")).toEqual({ label: "Fault flags" });
    expect(labelParts("crc_fail_count")).toEqual({ label: "Crc fail count" });
    expect(labelParts("sensor_delta_max")).toEqual({ label: "Sensor delta max" });
  });

  test("a row keeps the raw register name beside the label", () => {
    const row = rowOf("stall_omega_max_cps");
    expect(row.field.name).toBe("stall_omega_max_cps");
    expect(row.label).toBe("Stall omega max");
    expect(row.hint).toBe("counts/s");
  });
});

describe("values", () => {
  test("summarizeBlob gives the size and a hex prefix", () => {
    expect(summarizeBlob(new Uint8Array(0))).toBe("0 bytes");
    expect(summarizeBlob(new Uint8Array([0xab]))).toBe("1 byte, ab");
    expect(summarizeBlob(new Uint8Array([1, 2, 3, 4]))).toBe("4 bytes, 01 02 03 04");
    expect(summarizeBlob(new Uint8Array(110))).toBe("110 bytes, 00 00 00 00 ..");
  });

  test("formatRow summarizes blobs and formats everything else", () => {
    expect(formatRow(rowOf("pos_lut_points"), new Uint8Array(64))).toBe("64 bytes, 00 00 00 00 ..");
    expect(formatRow(rowOf("goal_position"), -1200)).toBe("-1200");
    expect(formatRow(rowOf("mode"), 3)).toBe("Position");
    expect(formatRow(rowOf("torque_enable"), true)).toBe("On");
    expect(formatRow(rowOf("limit_flags"), 0)).toBe("None");
    expect(formatRow(rowOf("limit_flags"), 0b1001)).toBe("Current limit, Stall permit");
    expect(formatRow(rowOf("window_floor_q15"), 4356)).toBe("13.3 %");
    expect(formatRow(rowOf("window_floor_q15"), 0)).toBe("Not reported");
  });
});

describe("search", () => {
  const index = searchIndex(model);

  test("one entry per row in table order", () => {
    expect(index).toHaveLength(fields.length);
    expect(index[0]).toEqual({
      label: "Model number",
      name: "model_number",
      tab: "Settings",
      group: "Identity and bus",
      addr: 0,
    });
    const goalAt = index.findIndex((e) => e.name === "goal_position");
    const posAt = index.findIndex((e) => e.name === "pos");
    expect(goalAt).toBeGreaterThan(posAt);
  });

  test("matches label and register name case-insensitively", () => {
    expect(matchRows(index, "GOAL").map((e) => e.name)).toEqual([
      "goal_duty",
      "goal_position",
      "goal_velocity",
      "goal_current",
    ]);
    expect(matchRows(index, "shunt r").map((e) => e.name)).toEqual(["shunt_r_mohm"]);
    expect(matchRows(index, "  stall omega ").map((e) => e.name)).toEqual(["stall_omega_max_cps"]);
  });

  test("matches an exact hex address", () => {
    expect(matchRows(index, "0x020").map((e) => e.name)).toEqual(["pos_min_phys_counts"]);
    expect(matchRows(index, "020").map((e) => e.name)).toEqual(["pos_min_phys_counts"]);
    expect(matchRows(index, "0X188").map((e) => e.name)).toEqual(["goal_position"]);
    expect(matchRows(index, "0x20")).toEqual([]);
  });

  test("empty query and a hit cap", () => {
    expect(matchRows(index, "")).toEqual([]);
    expect(matchRows(index, "   ")).toEqual([]);
    const hits = matchRows(index, "counts");
    expect(hits).toHaveLength(SEARCH_LIMIT);
    expect(hits.map((e) => e.name)).toEqual(
      index
        .filter((e) => e.name.includes("counts"))
        .slice(0, SEARCH_LIMIT)
        .map((e) => e.name),
    );
  });
});

test("editValues keeps every decoded register under its own kind", () => {
  const blob = new Uint8Array([1, 2]);
  const values = editValues(
    new Map<string, Value>([
      ["pos", { kind: "uint", value: 2048 }],
      ["trim_steps", { kind: "int", value: -3 }],
      ["torque_enable", { kind: "bool", value: true }],
      ["mode", { kind: "enum", value: 2 }],
      ["profile_words", { kind: "bytes", value: blob }],
    ]),
  );
  expect([...values]).toEqual([
    ["pos", 2048],
    ["trim_steps", -3],
    ["torque_enable", true],
    ["mode", 2],
    ["profile_words", blob],
  ]);
});

describe("real units", () => {
  const cal = {
    rawMin: 200,
    rawMax: 3800,
    angleMinCdeg: 0,
    angleMaxCdeg: 18000,
    gearRatioCenti: 100,
  };

  test("the trajectory limits read in deg/s and deg/s^2 through the calibration", () => {
    expect(realValue(rowOf("speed_ceiling_cps"), 1500, cal)).toBe("75°/s");
    expect(realValue(rowOf("velocity_limit_cps"), 1500, cal)).toBe("75°/s");
    expect(realValue(rowOf("accel_limit_q88"), 3840, cal)).toBe("1500°/s²");
  });

  test("a descending angle map leaves the trajectory limits unsigned", () => {
    const ccwLow = { ...cal, angleMinCdeg: 18000, angleMaxCdeg: 0 };
    expect(realValue(rowOf("speed_ceiling_cps"), 1500, ccwLow)).toBe("75°/s");
    expect(realValue(rowOf("velocity_limit_cps"), 1500, ccwLow)).toBe("75°/s");
    expect(realValue(rowOf("accel_limit_q88"), 3840, ccwLow)).toBe("1500°/s²");
  });

  test("without a usable calibration, or for any other register, the raw value stands alone", () => {
    expect(realValue(rowOf("velocity_limit_cps"), 1500, undefined)).toBeUndefined();
    expect(realValue(rowOf("velocity_limit_cps"), 1500, { ...cal, rawMax: 100 })).toBeUndefined();
    expect(realValue(rowOf("stall_omega_max_cps"), 1500, cal)).toBeUndefined();
  });
});

describe("soft limits", () => {
  const values = (lo: number, hi: number) =>
    new Map([
      ["pos_min_phys_counts", 82],
      ["pos_max_phys_counts", 3792],
      ["pos_min_soft_counts", lo],
      ["pos_max_soft_counts", hi],
    ]);

  test("0 / 0 reads as off, any other pair as on", () => {
    expect(softLimitsState(values(0, 0))).toEqual({ off: true });
    expect(softLimitsState(values(314, 3560))).toEqual({ off: false });
    expect(softLimitsState(values(0, 3560))).toEqual({ off: false });
  });

  test("a tab without both soft limits says nothing of them", () => {
    expect(softLimitsState(new Map([["pos_min_soft_counts", 0]]))).toBeUndefined();
  });

  test("the reader gives the rows' numbers and refuses what they do not hold", () => {
    const read = numberReader(values(314, 3560));
    expect(read("pos_max_phys_counts")).toBe(3792);
    expect(() => read("duty_max_q15")).toThrow("no number for duty_max_q15");
  });
});
