import type { Health } from "@openservocore/client";
import { expect, test } from "vitest";
import { countersLine, latchedLine, statements, trimLine } from "./health";

const clean: Health = {
  faultFlags: 0,
  unsaved: false,
  trimSteps: 0,
  crcFailCount: 0,
  framingDropCount: 0,
};

test("a clean servo states the all-clear alone", () => {
  expect(statements(clean)).toEqual([{ level: "ok", text: "No faults." }]);
});

test("one raised flag states that fault and drops the all-clear", () => {
  const s = statements({ ...clean, faultFlags: 1 << 2 });
  expect(s).toHaveLength(1);
  expect(s[0]?.level).toBe("fault");
  expect(s[0]?.text).toContain("Stall detected");
});

test("several raised flags state one sentence each, lowest bit first", () => {
  const s = statements({ ...clean, faultFlags: (1 << 0) | (1 << 1) | (1 << 7) });
  expect(s.map((x) => x.level)).toEqual(["fault", "fault", "fault"]);
  expect(s[0]?.text).toContain("Overcurrent");
  expect(s[1]?.text).toContain("Overheated");
  expect(s[2]?.text).toContain("Bus dead-man: no instruction reached the servo");
});

test("an undefined flag still states its bit: bit 5, no fault watches the supply", () => {
  expect(statements({ ...clean, faultFlags: 1 << 5 })[0]?.text).toContain("Unknown fault, bit 5.");
});

test("the config fault names the constant the belt refuses, read from the refused modes", () => {
  const ke = statements(
    { ...clean, faultFlags: 1 << 6 },
    { status: 0, refused: 0b1100, faultCode: 7 },
  );
  expect(ke[0]?.text).toBe(
    "Closed loop refused: the motor's Ke is unset. Run an identification: osc-ident run. The motor stays off until torque is switched off and on again.",
  );
  const cap = statements(
    { ...clean, faultFlags: 1 << 6 },
    { status: 1 << 1, refused: 0b1110, faultCode: 7 },
  );
  expect(cap[0]?.text).toContain("the current cap or the speed ceiling is unset");
  expect(statements({ ...clean, faultFlags: 1 << 6 })[0]?.text).toContain(
    "Closed loop refused: Ke, the current cap or the speed ceiling is unset.",
  );
});

test("every fault statement says how to clear it: torque off and on", () => {
  for (let bit = 0; bit < 8; bit++) {
    const s = statements({ ...clean, faultFlags: 1 << bit });
    expect(s[0]?.text).toContain("The motor stays off until torque is switched off and on again.");
  }
  expect(statements({ ...clean, faultFlags: 1 << 2 })[0]?.text).toBe(
    "Stall detected: holding current with no movement. The motor stays off until torque is switched off and on again.",
  );
});

test("unsaved changes are no health statement: the stored-state banner says them", () => {
  expect(statements({ ...clean, unsaved: true })).toEqual([{ level: "ok", text: "No faults." }]);
});

test("the counter lines carry sign and plurals", () => {
  expect(trimLine(clean)).toBe("Clock trim 0 steps");
  expect(trimLine({ ...clean, trimSteps: 3 })).toBe("Clock trim +3 steps");
  expect(trimLine({ ...clean, trimSteps: -1 })).toBe("Clock trim -1 step");
  expect(countersLine(clean)).toBe("0 CRC errors, 0 dropped frames");
  expect(countersLine({ ...clean, crcFailCount: 1, framingDropCount: 1 })).toBe(
    "1 CRC error, 1 dropped frame",
  );
  expect(countersLine({ ...clean, crcFailCount: 2, framingDropCount: 7 })).toBe(
    "2 CRC errors, 7 dropped frames",
  );
});

const MOVE_GOAL = "Move the goal away from the stop, then switch torque off and on.";
const TOGGLE = "Switch torque off and on to clear it.";

test("a motion fault with the goal at a stop says to move the goal before the ack", () => {
  expect(latchedLine(1 << 2, true)).toBe(
    `Motor is off: a fault is latched (stall detected). ${MOVE_GOAL}`,
  );
  expect(latchedLine((1 << 3) | (1 << 6), true)).toBe(
    `Motor is off: faults are latched (position error, closed loop refused). ${MOVE_GOAL}`,
  );
});

test("a goal clear of the stops, or the config fault alone, says only to toggle torque", () => {
  expect(latchedLine(1 << 3, false)).toBe(
    `Motor is off: a fault is latched (position error). ${TOGGLE}`,
  );
  expect(latchedLine(1 << 6, true)).toBe(
    `Motor is off: a fault is latched (closed loop refused). ${TOGGLE}`,
  );
});

test("several latched faults read as one list, lowest bit first", () => {
  expect(latchedLine((1 << 0) | (1 << 2) | (1 << 7), false)).toBe(
    `Motor is off: faults are latched (overcurrent, stall detected, bus dead-man). ${TOGGLE}`,
  );
});

test("a fault bit with no name falls back to the unnamed line", () => {
  expect(latchedLine(1 << 5, false)).toBe(`Motor is off: a fault is latched. ${TOGGLE}`);
  expect(latchedLine((1 << 3) | (1 << 5), true)).toBe(
    `Motor is off: a fault is latched. ${MOVE_GOAL}`,
  );
  expect(latchedLine(0, false)).toBe(`Motor is off: a fault is latched. ${TOGGLE}`);
});
