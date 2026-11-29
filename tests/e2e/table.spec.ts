import { expect, test } from "@playwright/test";
import { openTable, tableRow as row } from "./helpers";

/** Each group as label, row count, first register, last register. */
type Outline = [tab: string, groups: [string, number, string, string][]][];

// The table's outline, front to back: every group a run of the table in
// address order, so its count and its two ends fix its rows.
const OUTLINE: Outline = [
  ["Who it is", [["Who it is", 6, "model_number", "tel_chunks_max"]]],
  [
    "Now",
    [
      ["Status", 5, "fault_flags", "framing_drop_count"],
      ["State", 4, "mode_active", "limit_flags"],
      ["Estimates", 11, "theta_hat_q16", "r_hat_q12"],
      ["Every tick", 14, "pos", "sample_tick"],
      ["References", 5, "current_bias_counts", "window_v_floor_q15"],
      ["Chip health", 6, "tick_load_mean_q15", "stack_free_min"],
      ["Bench", 1, "bench_omega_ref_q16", "bench_omega_ref_q16"],
    ],
  ],
  [
    "Command",
    [
      ["Drive", 8, "torque_enable", "bus_deadman_ticks"],
      ["Position table", 4, "pos_lut_page", "pos_lut_state"],
      ["Telemetry stream", 5, "tel_chunk0_addr", "tel_count"],
      ["Burst capture", 4, "burst_duty_q15", "burst_chans"],
      ["Bench", 3, "bench_lamp_ticks", "bench_inject_half_periods"],
    ],
  ],
  ["How it talks", [["How it talks", 3, "id", "response_deadline_us"]]],
  [
    "Settings",
    [
      ["Travel", 4, "pos_min_phys_counts", "pos_max_soft_counts"],
      ["Drive", 2, "drive_polarity", "openloop_zero_brake"],
      ["Protection", 17, "current_limit_counts", "thermal_tau2_s"],
      ["Motion", 4, "speed_ceiling_cps", "pos_deadband_counts"],
      ["Tuning", 14, "p_kp_q88", "pot_fast_counts_per_a"],
    ],
  ],
  [
    "Calibration",
    [
      ["Motor", 11, "r_q12", "g_window_q016"],
      ["Thermal model", 6, "th_rise_q016", "ntc_k2_q24"],
      ["Position sensor", 4, "raw_min", "angle_max_cdeg"],
      ["Gear", 2, "gear_ratio_centi", "gear_class"],
      ["ADC", 1, "adc_wide_mid_q4", "adc_wide_mid_q4"],
      ["Board facts", 33, "ntc_site", "shunt_settle_q4"],
    ],
  ],
  ["Read profiles", [["Read profiles", 1, "profile_words", "profile_words"]]],
  ["Burst", [["Burst capture", 11, "burst_page_echo", "burst_frame_len"]]],
];

test("the tabs and groups follow the table's outline", async ({ page }) => {
  await openTable(page);
  await expect(page.getByRole("tab")).toHaveText(OUTLINE.map(([tab]) => tab));
  for (const [tab, groups] of OUTLINE) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    const panel = page.getByRole("tabpanel");
    const triggers = panel.locator("button[aria-expanded]:not([aria-haspopup])");
    await expect(triggers).toHaveText(
      groups.map(([label, count]) => new RegExp(`^${label}\\s*${count}$`)),
    );
    for (const [i, [, count, first, last]] of groups.entries()) {
      const trigger = triggers.nth(i);
      if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
      const rows = panel.locator(
        `[id="${await trigger.getAttribute("aria-controls")}"] [data-row]`,
      );
      await expect(rows).toHaveCount(count);
      await expect(rows.first()).toHaveAttribute("data-row", first);
      await expect(rows.last()).toHaveAttribute("data-row", last);
    }
  }
});

test("the How it talks tab reads the id row", async ({ page }) => {
  await openTable(page);
  await page.getByRole("tab", { name: "How it talks" }).click();
  await expect(row(page, "id").getByRole("cell")).toHaveText(/^1\b/);
});

test("the board facts read the sim's shunt resistance", async ({ page }) => {
  await openTable(page);
  await page.getByRole("tab", { name: "Calibration" }).click();
  await expect(row(page, "shunt_r_mohm").getByRole("cell")).toHaveText("60 mΩ");
});

test("the board facts read the sim's bias divider", async ({ page }) => {
  await openTable(page);
  await page.getByRole("tab", { name: "Calibration" }).click();
  await expect(row(page, "vmotor_bias_top_ohm").getByRole("cell")).toHaveText("430 Ω");
  await expect(row(page, "vmotor_bias_bot_ohm").getByRole("cell")).toHaveText("100 Ω");
});

test("vdd_mv is a board fact, read-only", async ({ page }) => {
  await openTable(page);
  await page.getByRole("tab", { name: "Calibration" }).click();
  const cell = row(page, "vdd_mv").getByRole("cell");
  await expect(cell).toHaveText(/^\d+ mV$/);
  await expect(cell.getByRole("button")).toHaveCount(0);
});

test("the Now tab reads an integer position", async ({ page }) => {
  await openTable(page);
  await page.getByRole("tab", { name: "Now" }).click();
  await expect(row(page, "pos").getByRole("cell")).toHaveText(/^\d+$/);
});

test("the Now tab reads the sim's unpublished window floor as not reported", async ({ page }) => {
  await openTable(page);
  await page.getByRole("tab", { name: "Now" }).click();
  await expect(row(page, "window_floor_q15").getByRole("cell")).toHaveText("Not reported");
});
