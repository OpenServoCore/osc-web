import { describe, expect, test } from "vitest";
import { expandFor, initialOpen, searchTarget, withOpen } from "./table-search";

const groups = [
  { key: "Command / Drive", expanded: false },
  { key: "Settings / Travel", expanded: true },
  { key: "Settings / Drive", expanded: false },
];

test("searchTarget names the tab, the group's key and the row", () => {
  expect(
    searchTarget({
      label: "Response deadline",
      name: "response_deadline_us",
      tab: "How it talks",
      group: "How it talks",
      addr: 0x152,
    }),
  ).toEqual({
    tab: "How it talks",
    group: "How it talks / How it talks",
    row: "response_deadline_us",
  });
});

test("initialOpen takes the model's defaults", () => {
  expect([...initialOpen(groups)]).toEqual([
    ["Command / Drive", false],
    ["Settings / Travel", true],
    ["Settings / Drive", false],
  ]);
});

test("withOpen sets one group and leaves the rest", () => {
  const open = withOpen(initialOpen(groups), "Settings / Travel", false);
  expect(open.get("Settings / Travel")).toBe(false);
  expect(open.get("Command / Drive")).toBe(false);
  expect(open.get("Settings / Drive")).toBe(false);
});

describe("expandFor", () => {
  test("expands a collapsed group and leaves the rest, a group of the same label too", () => {
    const open = expandFor(initialOpen(groups), "Settings / Drive");
    expect(open.get("Settings / Drive")).toBe(true);
    expect(open.get("Command / Drive")).toBe(false);
    expect(open.get("Settings / Travel")).toBe(true);
  });

  test("keeps the map itself when the group is already expanded", () => {
    const open = initialOpen(groups);
    expect(expandFor(open, "Settings / Travel")).toBe(open);
  });

  test("expands a group the map does not carry", () => {
    expect(expandFor(new Map(), "Calibration / Motor").get("Calibration / Motor")).toBe(true);
  });
});
