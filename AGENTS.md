# Dotfiles repository

This repository is the source of truth for personal configuration files. GNU Stow
links package directories into `$HOME`; edit files here, then re-stow them. Do not
edit a symlinked file under `$HOME` as if it were a separate copy.

## Private data and credentials (mandatory)

Real secrets belong in exactly one place: `private_files/.shellrc.d/private.sh`.
That file is git-ignored, stowed to `~/.shellrc.d/private.sh`, and sourced on shell
startup. Everything tracked in this repository must be safe to publish.

Before staging, committing, or pushing, actively check for private data:

1. Run `git status --short` and inspect every modified and untracked file.
2. Review the exact diff with `git diff` and `git diff --cached`.
3. Look for new literal credentials: API keys, tokens, passwords, private keys,
   session cookies, authorization headers, connection strings with passwords, and
   long random-looking strings.
4. Stage explicit paths only. Never use `git add -A`, `git add .`, or `git add -f`
   in this repository. Never force-add an ignored file.
5. If a real value is found, stop and do not commit or push. Move the value into
   `private_files/.shellrc.d/private.sh`, leave an environment-variable reference
   or placeholder in the tracked file, and tell the user what happened. If the
   value was already committed or pushed, report it immediately; do not rewrite
   history or force-push without explicit approval.
6. Never print a real secret value in command output or in your response. To check
   a value, inspect only whether the variable/file is present or set, or compare
   hashes/patterns without echoing the value.

Tracked files should use one of these instead of a literal value:

- OpenCode config: `{env:VARIABLE_NAME}` or an `env` list naming the variable.
- Examples and docs: an obvious placeholder such as `replace-with-your-key`.
- Shell snippets: reference the environment variable, not its value.

`private_files/.shellrc.d/private.sh.example` is the tracked template and must
contain placeholders only. Do not copy real values from `private.sh` into the
example, README, tests, commits, issues, or chat.

Do not track runtime or state files from live config directories. In particular,
`~/.config/opencode/` contains untracked runtime data such as `service.json`
(which contains a password), `cli.json`, sessions, logs, sockets, and
`node_modules`. Track only the intended dotfiles.

`.gitignore` already ignores `private_files/*` except the example, plus runtime
state. When adding a new secret-bearing or machine-local path, add an ignore rule
first and keep a placeholder example if the file is needed for setup. Use
`git check-ignore -v <path>` to confirm that a path is ignored. Only tracked files
reach the remote.

## How Stow and the Makefile work

- Each top-level package directory mirrors `$HOME`: `tmux/.tmux.conf` maps to
  `~/.tmux.conf`, and `ai_agents/.config/opencode/opencode.jsonc` maps to
  `~/.config/opencode/opencode.jsonc`.
- `make <package>` runs `stow -R <package>` from the repository root. The
  repository must live directly under `$HOME` (normally `~/dotfiles`), because
  Stow's default target is the repository's parent directory.
- Profiles such as `fedora`, `macbook`, and `cloud_ru`, and groups such as `base`
  and `agents`, combine packages and record their name in `.current-profile`.
  `make update` replays that stored target. Individual package targets do not
  change `.current-profile`.
- Stow links individual files into existing directories, so a live directory can
  hold both tracked symlinks and untracked runtime files. Adding a package file
  never imports the untracked files into Git.
- Stow refuses to overwrite a conflicting real file. Move or back it up first;
  never delete a user's existing file just to make Stow succeed.
- `make unstow` removes symlinks for all packages. Do not run it casually.
- `.gitignore` controls Git. `.stow-global-ignore` and package-local
  `.stow-local-ignore` files control which files Stow skips. They are separate.

When adding or changing a dotfile:

1. Put the file at the correct package path in this repository.
2. Run the package target or `make update` to restow it.
3. Verify the destination is a symlink into this repository (`readlink -f`).
4. Stage only the explicit path and review the staged diff for private data.
5. Update `README.md` and `make help` when packages or targets change.

## General working rules

- Check `git status --short` before editing. Preserve unrelated changes and
  untracked files; do not revert or overwrite work you did not make.
- Do not rewrite history, force-push, or change remotes without explicit approval.
- Keep Makefile targets and the README target tables in sync.
- Prefer small, focused commits with messages that describe the outcome.
- Do not commit generated noise, editor backups, `.DS_Store`, or runtime state.
