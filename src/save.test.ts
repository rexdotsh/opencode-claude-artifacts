import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  lutimes,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { savedName } from "./save.js";
import type { TokenLoader } from "./token.js";
import { createTools } from "./tools.js";

const UUID = "910c7c04-23f9-4619-a3e4-783082623ba8";
const VERSION = "1796000000-abcd";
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
        ver: VERSION,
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
    const name = savedName(UUID, VERSION, 0, path);
    expect(name).not.toContain("/");
    expect(name).not.toContain("\\");
  }
});

test("opening the save directory removes only stale regular files with our temp names", async () => {
  const dir = await scratch();
  const stale = `.${crypto.randomUUID()}.tmp`;
  const fresh = `.${crypto.randomUUID()}.tmp`;
  const link = `.${crypto.randomUUID()}.tmp`;
  const other = [".notes.tmp", `${crypto.randomUUID()}.tmp`, `${stale}.bak`, "page.html"];
  for (const name of [stale, ...other]) {
    await writeFile(join(dir, name), "old");
    await utimes(join(dir, name), 1, 1);
  }
  await writeFile(join(dir, fresh), "in progress");
  await symlink(join(dir, "page.html"), join(dir, link));
  await lutimes(join(dir, link), 1, 1);
  serve({});
  await createTools(tokens, dir, { maxReadChars: 5000, saveDir: dir }).read({ url: UUID }, signal);
  expect((await readdir(dir)).toSorted()).toEqual([fresh, link, ...other].toSorted());
});

test("repeated reads write each file once and replace only changed copies", async () => {
  const dir = await scratch();
  const files = { "data_a.txt": "flat", "data/a.txt": "data" };
  serve(files);
  const tools = createTools(tokens, dir, { maxReadChars: 5000, saveDir: dir });
  const first = await tools.read({ url: UUID }, signal);
  const names = await readdir(dir);
  expect(names).toHaveLength(2);
  const paths = names.map((name) => join(dir, name));
  for (const path of paths) {
    expect(first).toContain(path);
    await utimes(path, 1, 1);
  }
  const second = await tools.read({ url: UUID }, signal);
  expect(await readdir(dir)).toHaveLength(2);
  for (const path of paths) {
    expect(second).toContain(path);
    expect((await stat(path)).mtimeMs).toBe(1000);
  }
  await writeFile(paths[0] ?? "", "edit");
  await tools.read({ url: UUID }, signal);
  expect((await Promise.all(paths.map((path) => readFile(path, "utf8")))).toSorted()).toEqual([
    "data",
    "flat",
  ]);
});

test("a save directory that is a symlink is refused, and nothing is written through it", async () => {
  const target = await scratch();
  const link = join(await scratch(), "data");
  await symlink(target, link);
  serve({ "index.html": "page" });
  const error = await createTools(tokens, "/tmp", { maxReadChars: 5000, saveDir: link })
    .read({ url: UUID }, signal)
    .catch((caught: unknown) => String(caught));
  expect(error).toContain("must be a real directory");
  expect(await readdir(target)).toEqual([]);
});

test.each([
  ["without a save directory", null, "characters]"],
  ["with one", "dir", "the whole file is"],
])("the whole reply stays within maxReadChars %s", async (_name, saveDir, note) => {
  const files = Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => [`assets/file-${i}.txt`, "x"]),
  );
  serve({ "index.html": "a".repeat(5000), ...files });
  const dir = saveDir === null ? null : await scratch();
  const out = await createTools(tokens, "/tmp", { maxReadChars: 3000, saveDir: dir }).read(
    { url: UUID },
    signal,
  );
  expect(out.length).toBeLessThanOrEqual(3000);
  expect(out).toContain("[cut: the first");
  expect(out).toContain(note);
});
