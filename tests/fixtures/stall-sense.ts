import fixture from "./stall-24mhz.json";

/**
 * The recording's sense block under the table's register names. Its meta
 * keeps the keys the fields had when it was recorded, and it predates the
 * published bias divider: 0 reads as no divider.
 */
export function stallSenseRegisters(): Record<string, number> {
  const { gain_milli, vmotor_div_top, vmotor_div_bot, ...rest } = fixture.meta.sense;
  return {
    ...rest,
    shunt_gain_milli: gain_milli,
    vmotor_div_top_ohm: vmotor_div_top,
    vmotor_div_bot_ohm: vmotor_div_bot,
    vmotor_bias_top_ohm: 0,
    vmotor_bias_bot_ohm: 0,
  };
}
