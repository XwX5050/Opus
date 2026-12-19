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
