# opencode-claude-artifacts guidelines

An OpenCode V2 plugin (`@opencode/plugin`) that reads, publishes and manages Claude artifacts through [claude-artifacts-sdk](https://github.com/rexdotsh/claude-artifacts-sdk), plus a `login` CLI that mints the one-year token it uses.

## Layout

| Path | What |
|---|---|
| `src/index.ts` | The plugin: registers the tools under the `claude_artifacts` namespace, and the delete permission hook |
| `src/tools.ts` | What each tool does and says; input schemas (Effect Schema, which `@opencode/plugin` takes) |
| `src/settings.ts`, `src/read-reply.ts`, `src/save.ts` | Read options, capped replies and saving files under `saveDir` |
| `src/token.ts` | Loads the token once: `tokenCommand`, else `CLAUDE_ARTIFACTS_TOKEN`, else the login file |
| `src/files.ts`, `src/directory.ts` | Collects a local page or directory to publish; pins directories for both uploads and saves |
| `src/login.ts`, `src/cli.ts` | The `opencode-claude-artifacts login` helper |

## Commands

- `bun install --frozen-lockfile`
- `bun run check`: oxfmt, type-aware oxlint, `tsc`, tests. Required before every push.
- `bun run fix`: lint fixes and formatting.

## Rules

- **The token never leaves.** Not in a tool result, an error, a log or a test snapshot. A token command's stdout is never echoed, even when it fails.
- **Tool descriptions say what and when**, in 1–3 sentences; argument formats go on the schema field's `description` annotation.
- **Destructive actions ask.** `delete` goes through `ctx.permission.assert`, and the plugin's evaluate hook turns its default `allow` into `ask`.
- **Sharing only narrows.** The API refuses to widen access to an OAuth sign-in, and folders are browser-only; say so rather than trying another way.
- **Protocol lives in the SDK.** A frame-API fix goes there (and is re-pinned here), never as a second path in this repo.
- **Git installs run no build steps.** OpenCode installs the plugin through npm. Keep the TypeScript entry points, exact dependency pins and a script-free install (no `build`, `prepare`, `prepack` or install hooks).
- Code standards, testing and git rules are the SDK's: no `any`, no casts, typed failures, rare comments, tests only for bugs that hurt (a leaked token, an unasked delete, a dotfile published), table-driven, Conventional Commits, no AI attribution trailers, `git diff --cached --stat` before every commit, never commit `.env` or tokens.
