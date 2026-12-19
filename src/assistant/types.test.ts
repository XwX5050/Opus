import { expect, it } from "vitest";
import { effortName } from "./types";

it("labels reasoning levels in English independent of a CLI's localized option name", () => {
  expect(["low", "medium", "high", "xhigh", "max", "ultra"].map(id =>
    effortName({ id, name: "本地名称" }))).toEqual(["Low", "Medium", "High", "XHigh", "Max", "Ultra"]);
  expect(["default", "minimal", "disabled", "enabled", "auto"].map(id =>
    effortName({ id, name: id }))).toEqual(["Default", "Minimal", "Off", "On", "Auto"]);
  expect(effortName({ id: "xhigh", name: "Extra High" })).toBe("XHigh");
  expect(effortName({ id: "extra-high", name: "Extra High" })).toBe("XHigh");
  expect(effortName({ id:"reasoning_plus", name:"深入思考" })).toBe("Reasoning Plus");
});

it("orders known effort stops by their strength and preserves the wire IDs", async () => {
  const { effortStops } = await import("./types");
  const options = ["max", "extra-high", "medium", "low", "ultra", "high"].map(id => ({id, name:id}));
  const stops = effortStops({id:"sample", name:"Model", efforts:options, defaultEffort:"high"});
  expect(stops.map(stop => stop.id)).toEqual(["low","medium","high","extra-high","max","ultra"]);
  expect(options[0].id).toBe("max");
  expect(effortStops({id:"fixed",name:"Fixed",efforts:[]})).toEqual([]);
  expect(effortStops({id:"a",name:"A",efforts:options}).map(x=>x.id)[0]).toBe("");
});
