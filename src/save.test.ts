import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
  lutimes,
  mkdtempDisposable,
  readdir,
  readFile,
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
const scratch = () => mkdtempDisposable(join(tmpdir(), "save-test-"));

const serve = (files: Record<string, string>): void => {
  const respond = async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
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
  };
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  );
};

afterEach(() => {
  mock.restore();
});

test("names stay flat and inside the save directory", () => {
  for (const path of ["../../etc/passwd", "a/b/c.js", "..", "x\\..\\y"]) {
    const name = savedName(UUID, VERSION, 0, path);
    expect(name).not.toContain("/");
    expect(name).not.toContain("\\");
  }
});

test("opening the save directory removes only stale regular files with our temp names", async () => {
  await using temp = await scratch();
  const dir = temp.path;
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
  await using temp = await scratch();
  const dir = temp.path;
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
  await using dir = await scratch();
  await using outside = await scratch();
  const target = outside.path;
  const link = join(dir.path, "data");
  await symlink(target, link);
  serve({ "index.html": "page" });
  const error = await createTools(tokens, dir.path, { maxReadChars: 5000, saveDir: `${link}/` })
    .read({ url: UUID }, signal)
    .catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(await readdir(target)).toEqual([]);
});

test("an existing symlink is never reused, even if the bytes match", async () => {
  await using dir = await scratch();
  await using outside = await scratch();
  const target = join(outside.path, "other");
  const saved = join(dir.path, savedName(UUID, VERSION, 0, "index.html"));
  await writeFile(target, "page");
  await symlink(target, saved);
  serve({ "index.html": "page" });
  await createTools(tokens, dir.path, { maxReadChars: 5000, saveDir: dir.path }).read(
    { url: UUID },
    signal,
  );
  await writeFile(target, "changed");
  expect(await readFile(saved, "utf8")).toBe("page");
});

test.each([true, false])("the whole reply stays capped with saving=%p", async (save) => {
  const files = Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => [`assets/file-${i}.txt`, "x"]),
  );
  serve({ "index.html": "a".repeat(5000), ...files });
  await using dir = await scratch();
  const out = await createTools(tokens, dir.path, {
    maxReadChars: 3000,
    saveDir: save ? dir.path : null,
  }).read({ url: UUID }, signal);
  expect(out.length).toBeLessThanOrEqual(3000);
  expect(out).toContain("a".repeat(100));
  if (save) {
    const names = await readdir(dir.path);
    expect(names).toHaveLength(121);
    const page = names.find((name) => name.endsWith("index.html"));
    expect(await readFile(join(dir.path, page ?? ""), "utf8")).toBe("a".repeat(5000));
  }
});

test("a short reply that fits is not cut to reserve room for a warning", async () => {
  const page = "<title>short page</title>";
  serve({ "index.html": page });
  const out = await createTools(tokens, ".", { maxReadChars: 400, saveDir: null }).read(
    { url: UUID },
    signal,
  );
  expect(out).toContain(page);
});

test.each([1, 10, 64, 500])(
  "an oversized path cannot bypass a %i character limit",
  async (maxReadChars) => {
    serve({});
    const out = await createTools(tokens, ".", { maxReadChars, saveDir: null }).read(
      { url: UUID, path: "x".repeat(5000) },
      signal,
    );
    expect(out.length).toBeLessThanOrEqual(maxReadChars);
  },
);
