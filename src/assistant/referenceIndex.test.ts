import { expect, it } from "vitest";
import { createReferenceIndex, relativeKey } from "./referenceIndex";
import { isReferencePath } from "../document/referencePath";

it("only considers canonical descendants including Windows drive and UNC roots", () => {
  expect(relativeKey("/notes", "/notes2/private.md", "linux")).toBeNull();
  expect(relativeKey("/notes", "/notes/../outside.md", "linux")).toBeNull();
  expect(relativeKey("/notes/", "/notes/Foo/Bar.MD", "linux")).toBe("Foo/Bar.MD");
  expect(relativeKey("/NOTES", "/notes/Bar.md", "macos")).toBe("bar.md");
  expect(relativeKey("C:\\", "C:\\Notes\\Hi.md", "windows")).toBe("notes/hi.md");
  expect(relativeKey("C:\\Notes", "C:\\Notes2\\Hi.md", "windows")).toBeNull();
  expect(relativeKey("\\\\?\\C:\\Notes", "C:/Notes/Folder/File.md", "windows")).toBe("folder/file.md");
  expect(relativeKey("\\\\server\\share", "\\\\?\\UNC\\server\\share\\Paper.md", "windows")).toBe("paper.md");
});

it("keeps search local, restores prior matches after backspace, and ranks filenames first", () => {
  const index = createReferenceIndex({ paths: [
    "notes/Archive.md", "notes/Part.md", "Notes.md", "Notes 2.md", "hidden/.private.md",
    "a.txt", "相册/中文 标题.markdown", "z/a.md", "notes/notes.md",
  ], truncated: false }, "macos");
  const keys = (query: string) => index.search(query, new Set(["notes/part.md"]), new Set(["z/a.md"])).map(item => item.path);
  expect(keys("")[0]).toBe("z/a.md");
  expect(keys("notes.md")).toEqual(["Notes.md", "notes/notes.md"]);
  expect(keys("notes.md-x")).toEqual([]);
  expect(keys("notes.md-xy")).toEqual([]);
  expect(keys("note")).toEqual(["Notes.md", "Notes 2.md", "notes/notes.md", "notes/Archive.md"]);
  expect(keys("相册\\中文 标")).toEqual(["相册/中文 标题.markdown"]);
  expect(keys("a.md")).toEqual(["z/a.md"]);
  expect(keys("private")).toEqual([]);
});

it("only accepts plain visible relative Markdown paths in the send manifest", () => {
  for (const name of ["", "a.pdf", "../x.md", "a/../b.md", "/a.md", ".hidden.md", "x/.git/y.md",
    "c:/notes/brief.md", "file:///notes/a.md", "a\\b.md", "e\u0000x.md", "x\nname.md"]) {
    expect(isReferencePath(name), name).toBe(false);
  }
});
