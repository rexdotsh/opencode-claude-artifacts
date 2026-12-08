import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const COMMAND_TIMEOUT_MS = 120_000;

/** Where `opencode-claude-artifacts login` saves the token. */
export const tokenPath = (): string =>
  join(
    process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"),
    "opencode-claude-artifacts",
    "token",
  );

export type TokenSource = {
  /** Run once, without a shell; its trimmed stdout is the token. */
  command: readonly string[] | null;
  env: string | null;
  file: string;
};

export type TokenLoader = {
  get: () => Promise<string>;
  /** Drops the cached token, after the server rejects it. */
  forget: () => void;
};

export const tokenSource = (options: Readonly<Record<string, unknown>>): TokenSource | string => {
  const command = options["tokenCommand"];
  const valid =
    command === undefined ||
    (Array.isArray(command) &&
      command.length > 0 &&
      command.every((part): part is string => typeof part === "string" && part !== ""));
  if (!valid) {
    return 'tokenCommand must be a list of strings, e.g. ["op", "read", "op://Personal/Claude artifacts token/credential"]';
  }
  const env = process.env["CLAUDE_ARTIFACTS_TOKEN"]?.trim();
  return {
    command: command === undefined ? null : command.map(String),
    env: env === undefined || env === "" ? null : env,
    file: tokenPath(),
  };
};

const run = (command: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const [file = "", ...args] = command;
    execFile(
      file,
      args,
      { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        // Never the command's stdout: it may hold the token.
        const detail = stderr.trim().replaceAll(/\s+/g, " ").slice(0, 200);
        reject(new Error(`tokenCommand (${file}) failed${detail === "" ? "" : `: ${detail}`}`));
      },
    );
  });

const readSavedToken = async (path: string): Promise<string> => {
  try {
    return await readFile(path, "utf8");
  } catch {
    throw new Error(
      "no Claude artifacts token: set CLAUDE_ARTIFACTS_TOKEN, configure the plugin's tokenCommand, or run `bunx opencode-claude-artifacts login`",
    );
  }
};

/** The token from the configured command, else the environment, else the login file; loaded once. */
export const createTokenLoader = (source: TokenSource): TokenLoader => {
  let pending: Promise<string> | null = null;
  const load = async (): Promise<string> => {
    const raw =
      source.command === null
        ? (source.env ?? (await readSavedToken(source.file)))
        : await run(source.command);
    const token = raw.trim();
    if (token === "" || /\s/.test(token)) {
      throw new Error("the Claude artifacts token source gave an empty or malformed token");
    }
    return token;
  };
  return {
    get: () => {
      pending ??= load().catch((error: unknown) => {
        pending = null;
        throw error;
      });
      return pending;
    },
    forget: () => {
      pending = null;
    },
  };
};
