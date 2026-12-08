import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { localFiles } from "./files.js";

const dirs: string[] = [];

const site = async (files: Record<string, string>): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "files-test-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
};

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("a directory publishes its files, never dotfiles, node_modules or symlinked files", async () => {
  const dir = await site({
    "index.html": "<title> Q3  numbers </title>",
    "js/app.js": "1",
    ".env": "SECRET=1",
    ".git/config": "x",
    "node_modules/x/index.js": "x",
    "notes.xyz": "x",
  });
  await symlink("/etc/hostname", join(dir, "linked.txt"));
  const result = await localFiles(dir);
  if (typeof result === "string") {
    throw new Error(result);
  }
  expect(result.files.map((file) => [file.path, file.contentType])).toEqual([
    ["index.html", "text/html"],
    ["js/app.js", "text/javascript"],
  ]);
  expect(result.skipped).toEqual([
    "linked.txt (a symlink; copy the file in instead)",
    "notes.xyz (no content type for its extension)",
  ]);
  expect(result.title).toBe("Q3 numbers");
});

test.each([
  ["a directory without index.html", { "app.js": "1" }, "", "has no index.html"],
  ["a file that isn't HTML", { "notes.md": "x" }, "notes.md", "isn't an .html file"],
  ["a missing path", {}, "nope", "doesn't exist"],
])("refuses %s", async (_name, files, path, message) => {
  const dir = await site(files);
  expect(await localFiles(join(dir, path))).toContain(message);
});
