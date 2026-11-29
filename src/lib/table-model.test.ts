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
    new URL("../../../open-servo-core/descriptors/osc-servo/0.2.json", import.meta.url),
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
  test("the tabs and groups of the table's outline, in order", () => {
    expect(model.tabs.map((t) => [t.name, t.groups.map((g) => g.label)])).toEqual([
      ["Who it is", ["Who it is"]],
      ["Now", ["Status", "State", "Estimates", "Every tick", "References", "Chip health", "Bench"]],
      ["Command", ["Drive", "Position table", "Telemetry stream", "Burst capture", "Bench"]],
      ["How it talks", ["How it talks"]],
      ["Settings", ["Travel", "Drive", "Protection", "Motion", "Tuning"]],
      ["Calibration", ["Motor", "Thermal model", "Position sensor", "Gear", "ADC", "Board facts"]],
      ["Read profiles", ["Read profiles"]],
      ["Burst", ["Burst capture"]],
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

  test("the tabs read the table front to back", () => {
    const addrs = model.tabs.flatMap((t) =>
      t.groups.flatMap((g) => g.rows.map((r) => r.field.addr)),
    );
    expect(addrs).toEqual([...addrs].sort((a, b) => a - b));
  });

  test("a group's key is unique where two tabs share its label", () => {
    const groups = model.tabs.flatMap((t) => t.groups);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    expect(groups.filter((g) => g.label === "Drive").map((g) => g.key)).toEqual([
      "Command / Drive",
      "Settings / Drive",
    ]);
  });

  test("a block whose first field the descriptor lacks fails by name", () => {
    const lacking = fields.filter((f) => f.name !== "theta_hat_q16");
    expect(() => buildTable({ fields: () => lacking })).toThrow("descriptor has no theta_hat_q16");
  });

  test("the live tabs are the ones the servo changes on its own", () => {
    expect(model.tabs.filter((t) => t.live).map((t) => t.name)).toEqual([
      "Now",
      "Command",
      "Burst",
    ]);
  });

  test("help only on the three groups the spec allows", () => {
    const withHelp = model.tabs.flatMap((t) => t.groups.filter((g) => g.help).map((g) => g.label));
    expect(withHelp).toEqual(["Protection", "Tuning", "Motor"]);
  });

  test("collapsed by default where the spec says so", () => {
    const collapsed = model.tabs.flatMap((t) =>
      t.groups.filter((g) => !g.expanded).map((g) => g.key),
    );
    expect(collapsed).toEqual([
      "Command / Position table",
      "Settings / Tuning",
      "Calibration / Motor",
    ]);
  });

  test("who it is: the identity block", () => {
    const [group] = model.tabs[0]?.groups ?? [];
    expect(group?.rows.map((r) => r.field.name)).toEqual([
      "model_number",
      "firmware_version",
      "capability_flags",
      "hardware_revision",
      "tel_row_bytes_max",
      "tel_chunks_max",
    ]);
    for (const row of group?.rows ?? []) expect(row.editable).toBe(false);
  });

  test("now: the telemetry blocks", () => {
    expect(placement("fault_flags")).toEqual(["Now", "Status"]);
    expect(placement("trim_steps")).toEqual(["Now", "Status"]);
    expect(placement("framing_drop_count")).toEqual(["Now", "Status"]);
    expect(placement("mode_active")).toEqual(["Now", "State"]);
    expect(placement("fault_code")).toEqual(["Now", "State"]);
    expect(placement("limit_flags")).toEqual(["Now", "State"]);
    expect(rowOf("limit_flags").editable).toBe(false);
    expect(placement("theta_hat_q16")).toEqual(["Now", "Estimates"]);
    expect(placement("vbus_counts")).toEqual(["Now", "Estimates"]);
    expect(placement("t_ntc_cc")).toEqual(["Now", "Estimates"]);
    expect(placement("therm_flags")).toEqual(["Now", "Estimates"]);
    expect(placement("r_hat_q12")).toEqual(["Now", "Estimates"]);
    expect(placement("pos")).toEqual(["Now", "Every tick"]);
    expect(placement("sample_tick")).toEqual(["Now", "Every tick"]);
    expect(rowOf("pos").editable).toBe(false);
    expect(placement("current_bias_counts")).toEqual(["Now", "References"]);
    expect(placement("vref_raw")).toEqual(["Now", "References"]);
    expect(placement("window_floor_q15")).toEqual(["Now", "References"]);
    expect(placement("window_v_floor_q15")).toEqual(["Now", "References"]);
    expect(rowOf("window_floor_q15")).toMatchObject({ label: "Window floor", editable: false });
    expect(rowOf("window_floor_q15").hint).toBeUndefined();
    expect(placement("tick_load_mean_q15")).toEqual(["Now", "Chip health"]);
    expect(placement("write_late_count")).toEqual(["Now", "Chip health"]);
    expect(placement("stack_free_min")).toEqual(["Now", "Chip health"]);
    expect(rowOf("tick_load_mean_q15").editable).toBe(false);
    expect(rowOf("tel_drop_count").editable).toBe(true);
    expect(rowOf("write_late_count").editable).toBe(true);
    expect(placement("bench_omega_ref_q16")).toEqual(["Now", "Bench"]);
  });

  test("command: the control blocks", () => {
    expect(placement("torque_enable")).toEqual(["Command", "Drive"]);
    expect(placement("goal_position")).toEqual(["Command", "Drive"]);
    expect(placement("bus_deadman_ticks")).toEqual(["Command", "Drive"]);
    expect(rowOf("goal_position").editable).toBe(true);
    expect(placement("pos_lut_cmd")).toEqual(["Command", "Position table"]);
    expect(placement("pos_lut_state")).toEqual(["Command", "Position table"]);
    expect(rowOf("pos_lut_cmd").editable).toBe(true);
    expect(rowOf("pos_lut_points")).toMatchObject({ blob: true, editable: true });
    expect(rowOf("pos_lut_state").editable).toBe(false);
    expect(placement("tel_chunk0_addr")).toEqual(["Command", "Telemetry stream"]);
    expect(placement("tel_count")).toEqual(["Command", "Telemetry stream"]);
    expect(rowOf("tel_count").editable).toBe(true);
    expect(placement("burst_chans")).toEqual(["Command", "Burst capture"]);
    expect(placement("bench_lamp_ticks")).toEqual(["Command", "Bench"]);
    expect(placement("bench_inject_half_periods")).toEqual(["Command", "Bench"]);
  });

  test("how it talks: id and baud are read-only with links; the deadline is editable", () => {
    expect(placement("id")).toEqual(["How it talks", "How it talks"]);
    expect(placement("response_deadline_us")).toEqual(["How it talks", "How it talks"]);
    expect(rowOf("id")).toMatchObject({ editable: false, link: "servo" });
    expect(rowOf("baud_rate_idx")).toMatchObject({ editable: false, link: "connection" });
    expect(rowOf("response_deadline_us")).toMatchObject({ editable: true });
    expect(rowOf("response_deadline_us").link).toBeUndefined();
    expect(rowOf("model_number")).toMatchObject({ editable: false });
    expect(rowOf("model_number").link).toBeUndefined();
  });

  test("settings: travel, drive, protection, motion and tuning", () => {
    expect(placement("pos_min_phys_counts")).toEqual(["Settings", "Travel"]);
    expect(placement("pos_max_soft_counts")).toEqual(["Settings", "Travel"]);
    expect(placement("drive_polarity")).toEqual(["Settings", "Drive"]);
    expect(placement("openloop_zero_brake")).toEqual(["Settings", "Drive"]);
    expect(placement("current_limit_counts")).toEqual(["Settings", "Protection"]);
    expect(placement("collision_trip_counts")).toEqual(["Settings", "Protection"]);
    expect(placement("rail_fold_q8")).toEqual(["Settings", "Protection"]);
    expect(placement("pos_error_time_ticks")).toEqual(["Settings", "Protection"]);
    expect(placement("sensor_bad_count")).toEqual(["Settings", "Protection"]);
    expect(placement("cutoff_cc")).toEqual(["Settings", "Protection"]);
    expect(placement("thermal_tau2_s")).toEqual(["Settings", "Protection"]);
    expect(placement("speed_ceiling_cps")).toEqual(["Settings", "Motion"]);
    expect(placement("accel_limit_q88")).toEqual(["Settings", "Motion"]);
    expect(placement("pos_deadband_counts")).toEqual(["Settings", "Motion"]);
    expect(placement("p_kp_q88")).toEqual(["Settings", "Tuning"]);
    expect(placement("j_ff_q88")).toEqual(["Settings", "Tuning"]);
    expect(placement("duty_max_q15")).toEqual(["Settings", "Tuning"]);
    expect(placement("l1_q016")).toEqual(["Settings", "Tuning"]);
    expect(placement("pot_fast_counts_per_a")).toEqual(["Settings", "Tuning"]);
    expect(rowOf("pot_steady_counts_per_a").editable).toBe(true);
    expect(rowOf("pot_fast_counts_per_a").editable).toBe(true);
  });

  test("calibration: the position sensor and gear ratio link to the servo page", () => {
    const linked = model.tabs[5]?.groups.flatMap((g) => g.rows.filter((r) => r.link === "servo"));
    expect(linked?.map((r) => r.field.name)).toEqual([
      "raw_min",
      "raw_max",
      "angle_min_cdeg",
      "angle_max_cdeg",
      "gear_ratio_centi",
    ]);
    for (const row of linked ?? []) expect(row.editable).toBe(false);
    expect(placement("gear_ratio_centi")).toEqual(["Calibration", "Gear"]);
    expect(placement("gear_class")).toEqual(["Calibration", "Gear"]);
    expect(rowOf("gear_class").editable).toBe(true);
  });

  test("calibration: the motor, the thermal model, the ADC and the board facts", () => {
    expect(placement("r_q12")).toEqual(["Calibration", "Motor"]);
    expect(placement("ke_vpc_q412")).toEqual(["Calibration", "Motor"]);
    expect(placement("g_window_q016")).toEqual(["Calibration", "Motor"]);
    expect(rowOf("r_brush_q12").editable).toBe(true);
    expect(rowOf("g_window_q016").editable).toBe(true);
    expect(placement("th_rise_q016")).toEqual(["Calibration", "Thermal model"]);
    expect(placement("ntc_k2_q24")).toEqual(["Calibration", "Thermal model"]);
    expect(placement("adc_wide_mid_q4")).toEqual(["Calibration", "ADC"]);
    expect(placement("ntc_site")).toEqual(["Calibration", "Board facts"]);
    expect(placement("ntc_beta")).toEqual(["Calibration", "Board facts"]);
    expect(placement("shunt_r_mohm")).toEqual(["Calibration", "Board facts"]);
    expect(placement("vmotor_bias_nom_counts")).toEqual(["Calibration", "Board facts"]);
    expect(placement("v_window_min_ticks")).toEqual(["Calibration", "Board facts"]);
    expect(placement("shunt_settle_q4")).toEqual(["Calibration", "Board facts"]);
    const board = model.tabs[5]?.groups.find((g) => g.label === "Board facts");
    for (const row of board?.rows ?? []) expect(row.editable).toBe(false);
    expect(rowOf("vdd_mv").editable).toBe(false);
  });

  test("read profiles and the burst page", () => {
    expect(placement("profile_words")).toEqual(["Read profiles", "Read profiles"]);
    expect(rowOf("profile_words")).toMatchObject({ blob: true, editable: true });
    expect(placement("burst_page_echo")).toEqual(["Burst", "Burst capture"]);
    expect(placement("burst_frame_len")).toEqual(["Burst", "Burst capture"]);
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
      tab: "Who it is",
      group: "Who it is",
      addr: 0,
    });
    const goalAt = index.findIndex((e) => e.name === "goal_position");
    const posAt = index.findIndex((e) => e.name === "pos");
    expect(goalAt).toBeGreaterThan(posAt);
  });

  test("matches label and register name case-insensitively", () => {
    expect(matchRows(index, "GOAL").map((e) => e.name)).toEqual([
      "goal_duty",
      "goal_current",
      "goal_velocity",
      "goal_position",
    ]);
    expect(matchRows(index, "shunt r").map((e) => e.name)).toEqual(["shunt_r_mohm"]);
    expect(matchRows(index, "  stall omega ").map((e) => e.name)).toEqual(["stall_omega_max_cps"]);
  });

  test("matches an exact hex address", () => {
    expect(matchRows(index, "0x160").map((e) => e.name)).toEqual(["pos_min_phys_counts"]);
    expect(matchRows(index, "160").map((e) => e.name)).toEqual(["pos_min_phys_counts"]);
    expect(matchRows(index, "0X0DC").map((e) => e.name)).toEqual(["goal_position"]);
    expect(matchRows(index, "0x16")).toEqual([]);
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
