import { expect, it } from "vitest";
import { assistantError, effortName } from "./types";

it("points setup errors to the Ask Opus settings tab", () => {
  for (const error of ["unavailable", "auth"]) {
    expect(assistantError(error)).toContain("设置 → Ask Opus");
  }
});

it("distinguishes an input limit from an incomplete response", () => {
  expect(assistantError("contextTooLong")).toMatch(/模型.*引用/);
  expect(assistantError("tooLarge")).toContain("回复");
});

it("labels reasoning levels in lowercase English independent of the CLI's capitalization", () => {
  expect(["low", "medium", "high", "xhigh", "max", "ultra"].map(id =>
    effortName({ id, name: "本地名称" }))).toEqual(["low", "medium", "high", "xhigh", "max", "ultra"]);
  expect(["default", "minimal", "disabled", "enabled", "auto"].map(id =>
    effortName({ id, name: id }))).toEqual(["default", "minimal", "off", "on", "auto"]);
  expect(effortName({ id: "xhigh", name: "Extra High" })).toBe("xhigh");
  expect(effortName({ id: "extra-high", name: "Extra High" })).toBe("xhigh");
  expect(effortName({ id: "reasoning_plus", name: "深入思考" })).toBe("reasoning plus");
  expect(effortName({ id: "custom", name: "DEEP Thought" })).toBe("deep thought");
  expect(effortName({ id: "PERSISTENT", name: "已本地化" })).toBe("persistent");
});

it("orders known effort stops by their strength and preserves the wire IDs", async () => {
  const { effortStops } = await import("./types");
  const options = ["max", "extra-high", "medium", "low", "ultra", "high"].map(id => ({id, name:id}));
  const stops = effortStops({id:"sample", name:"Model", efforts:options, defaultEffort:"high"});
  expect(stops.map(stop => stop.id)).toEqual(["low","medium","high","extra-high","max","ultra"]);
  expect(options[0].id).toBe("max");
  expect(effortStops({id:"fixed",name:"Fixed",efforts:[]})).toEqual([]);
  expect(effortStops({id:"a",name:"A",efforts:options}).map(x=>x.id)[0]).toBe("");
  expect(effortStops({ id: "b", name: "B", efforts: [
    { id: "XHigh", name: "EXTRA HIGH" }, { id: "Default", name: "DEFAULT" },
  ] }).map(x => x.id)).toEqual(["Default", "XHigh"]);
});
