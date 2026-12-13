# opencode-claude-artifacts

An [OpenCode](https://opencode.ai) plugin for Claude artifacts (the pages at `claude.ai/artifact/…`): read them, publish local HTML as one, list yours, see their versions, narrow who can open them, and delete them. Built on [claude-artifacts-sdk](https://github.com/rexdotsh/claude-artifacts-sdk).

> **Unofficial.** It speaks claude.ai's private artifact API, as Claude Code does. Anthropic can change or close it at any time.

## Install

Add it to `opencode.json(c)` (global or per project). OpenCode installs it from GitHub:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:rexdotsh/opencode-claude-artifacts",
      "options": {
        // Optional: run once to get the token, without a shell. Here, from 1Password.
        "tokenCommand": ["op", "read", "op://Personal/Claude artifacts token/credential"],
        // Optional: most characters of a file's text `read` returns (default 20000).
        "maxReadChars": 20000,
        // Optional: `read` also saves every file of the artifact here, in full.
        "saveDir": "/absolute/path/for/artifact-files",
      },
    },
  ],
}
```

It needs OpenCode 2 (`@opencode/plugin`).

## Token

The plugin uses a claude.ai OAuth access token, looked up once on first use:

1. `tokenCommand`, if configured: its trimmed stdout.
2. else `CLAUDE_ARTIFACTS_TOKEN` in OpenCode's environment.
3. else the file the login helper saves, `~/.config/opencode-claude-artifacts/token`.

Mint one with the login helper. It prints a claude.ai link; sign in, approve, and paste back the code the page shows:

```sh
bunx github:rexdotsh/opencode-claude-artifacts login           # saves it to the file above (mode 600)
bunx github:rexdotsh/opencode-claude-artifacts login --print   # prints it instead, to pipe into a secret store
```

The token lasts a year and is never refreshed (a refresh would swap it for an 8-hour one), the same way `claude setup-token` and [kleis](https://github.com/rexdotsh/kleis) mint theirs. When it expires or is revoked, the tools say so: run the login again. The token is never logged or put in a tool's result.

## Tools

All under the `claude_artifacts` namespace:

| Tool | Does |
|---|---|
| `read` | An artifact's title, version, audience, file list, and one file's source (`index.html` by default); the whole reply stays within `maxReadChars`, and anything cut says so. With `saveDir`, every file read is also saved there in full, as `artifact-<uuid>-<version>-<read id>-<index>-<path with / and other symbols as _>`, and the reply names each saved path. The directory is opened once and must not be a symlink; files are written through it to a temp name and renamed into place. Files over the SDK's size limits (32 MiB each, 64 MiB a read) are listed under "Not read" |
| `publish` | Publishes an `.html` file, or a directory with an `index.html` and its assets (dotfiles, `node_modules` and symlinks are left out), as a new artifact or an update to one of yours (`patch` by default, or `replace`) |
| `list` | Your artifacts, ones shared with you, or both; 50 a page |
| `versions` | An artifact's version history (owner only) |
| `unshare` | Makes one of your artifacts private, or stops sharing it with given account UUIDs |
| `delete` | Deletes one of your artifacts for everyone. It always asks you first |

**Sharing can only be narrowed here.** A new artifact is private, and the API refuses any change that gives someone more access to an OAuth sign-in (`oauth_widen`); folders are browser-only too. To share with your organization or with people, use the artifact's **Share** menu on claude.ai.

## Permissions

`delete` asks every time unless a rule denies it. `publish` checks the `claude_artifact_publish` action (allowed by default); to be asked before anything is uploaded:

```jsonc
{
  "permissions": [{ "action": "claude_artifact_publish", "resource": "*", "effect": "ask" }],
}
```

## Development

```sh
bun install
bun run check   # format, lint, typecheck, tests
```

To try a local checkout, point `plugins` at its directory (`"package": "/path/to/opencode-claude-artifacts"`).
