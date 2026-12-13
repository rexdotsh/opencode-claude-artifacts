import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { lstat, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { savedName } from "./save.js";
import type { TokenLoader } from "./token.js";
import { createTools } from "./tools.js";

const UUID = "910c7c04-23f9-4619-a3e4-783082623ba8";
const tokens: TokenLoader = { get: async () => "token", forget: () => undefined };
const signal = new AbortController().signal;
const dirs: string[] = [];

const scratch = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "save-test-"));
  dirs.push(dir);
  return dir;
};

const serve = (files: Record<string, string>): void => {
  spyOn(globalThis, "fetch").mockImplementation((async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "api.anthropic.com") {
      return Response.json({
        ver: "1796000000-abcd",
        title: "Q3",
        assetToken: "asset",
        files: Object.keys(files).map((path) => ({ path, contentType: "text/plain" })),
      });
    }
    const path = decodeURIComponent(url.pathname.replace(/^\/_f\/[^/]+\/_src\//, ""));
    return new Response(files[path] ?? "", { headers: { "content-type": "text/plain" } });
  }) as typeof fetch);
};

afterEach(async () => {
  mock.restore();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test("names stay flat and inside the save directory", () => {
  for (const path of ["../../etc/passwd", "a/b/c.js", "..", "x\\..\\y"]) {
    const name = savedName(UUID, 0, path);
    expect(name).toStartWith(`artifact-${UUID}-0-`);
    expect(name).not.toContain("/");
    expect(name).not.toContain("\\");
  }
});

test("read saves every file and replaces a symlink at a saved name instead of writing through it", async () => {
  const dir = await scratch();
  const outside = join(await scratch(), "victim.txt");
  await writeFile(outside, "untouched");
  await symlink(outside, join(dir, savedName(UUID, 1, "data/a.txt")));
  serve({ "index.html": "page", "data/a.txt": "data" });

  const out = await createTools(tokens, "/tmp", { maxReadChars: 100, saveDir: dir }).read(
    { url: UUID },
    signal,
  );

  expect(await readFile(outside, "utf8")).toBe("untouched");
  const saved = join(dir, savedName(UUID, 1, "data/a.txt"));
  expect((await lstat(saved)).isSymbolicLink()).toBe(false);
  expect(await readFile(saved, "utf8")).toBe("data");
  expect((await readdir(dir)).toSorted()).toEqual(
    [savedName(UUID, 0, "index.html"), savedName(UUID, 1, "data/a.txt")].toSorted(),
  );
  expect(out).toContain(`saved: ${saved}`);
});

test.each([
  ["without a save directory", null, "[cut: the first 10 of 26 characters]"],
  ["with one", "dir", "the whole file is"],
])("long text is cut %s", async (_name, saveDir, note) => {
  serve({ "index.html": "abcdefghijklmnopqrstuvwxyz" });
  const dir = saveDir === null ? null : await scratch();
  const out = await createTools(tokens, "/tmp", { maxReadChars: 10, saveDir: dir }).read(
    { url: UUID },
    signal,
  );
  expect(out).toContain("abcdefghij\n[cut");
  expect(out).not.toContain("abcdefghijk");
  expect(out).toContain(note);
});
