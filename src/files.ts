import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";

import { contentTypeForPath, type PublishFile } from "claude-artifacts-sdk";

export type LocalFiles = {
  files: PublishFile[];
  /** Files left out, with why. */
  skipped: string[];
  /** The page's <title>, else the file or directory name. */
  title: string;
};

const TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;

const titleOf = (page: Uint8Array, fallback: string): string => {
  const head = new TextDecoder().decode(page.subarray(0, 8192));
  const title = TITLE_RE.exec(head)?.[1]?.replaceAll(/\s+/g, " ").trim() ?? "";
  return title === "" ? fallback : title.slice(0, 200);
};

const walk = async (root: string, dir: string, out: LocalFiles): Promise<void> => {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const absolute = join(dir, entry.name);
    const published = relative(root, absolute).split(sep).join("/");
    if (entry.name.startsWith(".") || entry.name === "node_modules") {
      continue;
    }
    if (entry.isSymbolicLink()) {
      out.skipped.push(`${published} (a symlink; copy the file in instead)`);
    } else if (entry.isDirectory()) {
      await walk(root, absolute, out);
    } else if (entry.isFile()) {
      const contentType = contentTypeForPath(published);
      if (contentType === null) {
        out.skipped.push(`${published} (no content type for its extension)`);
      } else {
        out.files.push({ path: published, content: await readFile(absolute), contentType });
      }
    }
  }
};

/** An HTML file as the page, or a directory holding index.html with everything it needs. */
export const localFiles = async (path: string): Promise<LocalFiles | string> => {
  const stat = await lstat(path).catch(() => null);
  if (stat === null) {
    return `${path} doesn't exist`;
  }
  if (stat.isFile()) {
    if (!/\.html?$/i.test(path)) {
      return `${path} isn't an .html file; publish an HTML page or a directory with an index.html`;
    }
    const page = await readFile(path);
    return {
      files: [{ path: "index.html", content: page, contentType: "text/html" }],
      skipped: [],
      title: titleOf(page, basename(path).replace(/\.html?$/i, "")),
    };
  }
  if (!stat.isDirectory()) {
    return `${path} is neither a file nor a directory`;
  }
  const out: LocalFiles = { files: [], skipped: [], title: "" };
  await walk(path, path, out);
  const page = out.files.find((file) => file.path === "index.html");
  if (page === undefined || typeof page.content === "string") {
    return `${path} has no index.html`;
  }
  return { ...out, title: titleOf(page.content, basename(path)) };
};
