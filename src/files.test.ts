import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { withDirectory } from "./directory.js";
import { localFiles } from "./files.js";

test("directory uploads exclude hidden assets, dependencies, symlinks and unknown extensions", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "site-"));
  for (const path of [
    "index.html",
    "js/app.js",
    ".private.json",
    "js/.config/keys.json",
    "node_modules/x/index.js",
    "notes.constructor",
  ]) {
    const file = join(dir.path, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, path);
  }
  await symlink(join(dir.path, ".private.json"), join(dir.path, "linked.json"));
  await symlink(join(dir.path, "js/.config"), join(dir.path, "linked-dir"));
  const result = await localFiles(dir.path);
  if (typeof result === "string") {
    throw new Error(result);
  }
  expect(result.files.map((file) => file.path).toSorted()).toEqual(["index.html", "js/app.js"]);
});

test("a symlink cannot supply the required page, directly or in a directory", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "site-"));
  const secret = join(dir.path, ".private.html");
  const page = join(dir.path, "index.html");
  await writeFile(secret, "private");
  await symlink(secret, page);
  for (const path of [dir.path, page]) {
    expect(typeof (await localFiles(path))).toBe("string");
  }
});

test.if(existsSync("/proc/self/fd"))(
  "swapping an open directory for a link cannot redirect a nested upload",
  async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "site-"));
    const site = join(dir.path, "site");
    const outside = join(dir.path, "outside");
    await Promise.all([mkdir(site), mkdir(outside)]);
    await writeFile(join(site, "index.html"), "<title>site</title>");
    await writeFile(join(outside, "index.html"), "<title>private</title>");
    await withDirectory(site, async (base) => {
      await rename(site, join(dir.path, "moved"));
      await symlink(outside, site);
      expect(await localFiles(join(base, "index.html"))).toMatchObject({ title: "site" });
    });
  },
);
