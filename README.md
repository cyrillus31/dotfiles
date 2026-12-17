# Dotfiles

Personal configuration files for shell, terminals, editors, desktop, and AI agents.
The repository is a [GNU Stow](https://www.gnu.org/software/stow/) package tree: each
top-level directory mirrors `$HOME`, and symlinks put its files in place. The
`Makefile` wraps Stow with named profiles, smaller groups, and maintenance targets.

## Requirements

Required on every machine:

- `git`
- `make`
- GNU Stow

| System | Install |
| --- | --- |
| macOS | `xcode-select --install` (gives `git` and `make`), then `brew install stow` |
| Debian / Ubuntu | `sudo apt update && sudo apt install -y git make stow` |
| Fedora | `sudo dnf install -y git make stow` |
| Arch Linux | `sudo pacman -S --needed git make stow` |
| openSUSE | `sudo zypper install git make stow` |

Other tools are needed only for the packages you actually use:

| Package | Software it expects |
| --- | --- |
| `shell`, `shell_bash_fedora` | Bash |
| `shell_zsh` | Zsh, `zsh-autosuggestions`, `fzf`, `starship`, `fastfetch` |
| `kitty`, `alacritty` | Kitty or Alacritty terminal |
| `starship` | Starship prompt |
| `tmux`, `vim` | tmux and Vim |
| `qtile` | Qtile and Rofi (Linux/X11) |
| `herdr`, `rustyvibes` | Herdr and RustyVibes |
| `iterm2`, `aerospace` | iTerm2 and AeroSpace (macOS) |
| `ai_agents` | Claude Code, Codex, and OpenCode; OpenCode model setup also needs `CLOUD_RU_FOUNDATION_MODELS_API_KEY` |

`make check` additionally needs Python 3.11+, Bash, and Zsh.

## Quick start

Clone the repository **directly under your home directory**. Stow's default target
is the parent of the repository, so `~/dotfiles` links into `$HOME`.

```bash
git clone git@github.com:cyrillus31/dotfiles.git ~/dotfiles
cd ~/dotfiles
make help
```

Pick a machine profile, for example:

```bash
make fedora          # Fedora workstation
make fedora_desktop  # Fedora + Qtile + both terminals
make macbook         # macOS laptop
make yandex_macbook  # macOS laptop with Yandex work config
make cloud_ru        # cloud.ru work machine
make common          # shared set only
```

Or install a smaller group or a single package:

```bash
make base       # shell, tmux, vim, starship, private files
make terminals  # kitty + alacritty
make agents     # AI agent configs
make kitty      # just one package
```

Start a new shell after stowing shell changes. Stow reports conflicts instead of
overwriting existing files; move them aside first.

### Other checkout locations and profile checks

Existing profile targets and `make update` keep their additive behavior. Stow
still targets the checkout's parent directory by default. For a checkout located
elsewhere, pass `STOW_TARGET="$HOME"` explicitly.

```sh
make dry-run PROFILE=macbook STOW_TARGET="$HOME"
make macbook STOW_TARGET="$HOME"
make check
```

`make reconcile PROFILE=macbook` is an **opt-in** profile switch: it previews the
combined operation, removes links for packages unique to the saved profile, and
installs the new profile. It does not delete package contents. With no saved
profile, no previous profile is assumed. Normal profile targets never remove
old profile packages. Avoid concurrent profile installations (`make -j`).

`make backup` moves existing configs out of the way. Backups live in unique
`~/.dotfiles-backup.*` directories, include directories and dangling symlinks,
and report failures. `make backup-copy` copies instead of moving.

## Private files and secrets

Real secrets live in exactly one place: `private_files/.shellrc.d/private.sh`.
That file is git-ignored. It is stowed to `~/.shellrc.d/private.sh` and sourced
by `~/.shellrc.sh` on shell startup.

The tracked template is `private_files/.shellrc.d/private.sh.example`. It contains
placeholders only. On a new machine:

```bash
cd ~/dotfiles
cp private_files/.shellrc.d/private.sh.example private_files/.shellrc.d/private.sh
$EDITOR private_files/.shellrc.d/private.sh   # fill in real values
make private_files
```

OpenCode's model configuration lives in
`ai_agents/.config/opencode/opencode.jsonc`. It references the key through the
environment variable `CLOUD_RU_FOUNDATION_MODELS_API_KEY`; the value comes from
`private.sh` and is never stored in the tracked OpenCode config.

Rules of thumb:

- Tracked files, examples, docs, and commit messages contain placeholders or
  environment-variable names, never real values.
- Runtime files from live config directories (for example OpenCode's
  `service.json`, sessions, logs, sockets, and `node_modules`) are not tracked.
- `.gitignore` excludes `private_files/*` except the example, plus runtime state.
  Never force-add an ignored file.
- The repository's [`AGENTS.md`](AGENTS.md) tells AI agents how to check for
  leaked secrets before staging, committing, or pushing.

## How it works

- Each top-level directory is a Stow package that mirrors `$HOME`. For example,
  `tmux/.tmux.conf` becomes `~/.tmux.conf` and
  `kitty/.config/kitty/kitty.conf` becomes `~/.config/kitty/kitty.conf`.
- `make <package>` runs `stow` with `-R <package>`, the shared `STOW_FLAGS`, and
  `--target="$(STOW_TARGET)"`. `STOW_TARGET` defaults to the repository's parent
  directory. `-R` restows an already-linked package after files are added or
  removed.
- A **profile** is a named combination of packages for a machine or job, such as
  `fedora` or `cloud_ru`. A **group** is a smaller reusable subset, such as `base`.
  Both write their name to `.current-profile`.
- `make update` reads `.current-profile` and reruns that profile or group.
  `.current-profile` itself is untracked; `.current-profile.example` is tracked.
- `make unstow` removes the dotfile symlinks. Use it deliberately.
- `.gitignore` controls what Git tracks. `.stow-global-ignore`, package-local
  `.stow-local-ignore` files, and `STOW_FLAGS` control what Stow skips when
  linking. They are separate mechanisms.
- When a destination directory already exists (for example
  `~/.config/opencode` with runtime files), Stow links only the tracked files
  into that directory and leaves everything else alone.

Typical edit cycle:

```bash
cd ~/dotfiles
$EDITOR tmux/.tmux.conf
make tmux                 # or: make update
git status --short        # check explicit paths before staging
git add tmux/.tmux.conf
git commit -m "..."
git push
```

## Codex

The `ai_agents` package installs Codex alongside Claude and OpenCode:

- `~/.agents/skills/`: all shared skills, including `clarity-from-zero` for technical
  explanations that assume no project context.
- `~/.codex/AGENTS.md`: a link to the original `CLAUDE.md`, shared verbatim
  with Claude, including its original paths and examples.
- `~/.codex/hooks/herdr-session.py`: optional Herdr session identification.

```sh
make codex-setup STOW_TARGET="$HOME"
make codex-mcp STOW_TARGET="$HOME"  # optional: import local Claude HTTP MCP declarations
make codex-doctor
```

Install the Codex CLI separately and use `codex login` for authentication.
`codex-setup` first stows the agent files, then adds missing configuration values:
reasoning effort, an instruction-reading budget large enough for the existing
instructions, OpenAI documentation MCP, optional research/review profiles, and
the Herdr SessionStart hook. Review and trust that hook through Codex `/hooks`
before it can run; installing it does not grant hook trust. Existing values, model
selection, comments, project trust, permissions, credentials, and server settings
take precedence. Configuration updates get unique backups. Plain `make ai_agents`
only installs files and does not edit `config.toml`. Stow reports conflicts instead
of replacing existing files.

`codex-mcp` reads user-level HTTP servers from local `~/.claude.json`; unsupported
transports and URLs containing credentials/query parameters are skipped. URLs are
written only to the local Codex config. Header values are **never copied**: the
command prints environment variable names to set locally with the full header
value (including `Bearer ` where applicable). Existing Codex server values win.
Use `codex mcp login <server>` for servers requiring OAuth. Project-scoped Claude
MCP declarations are not imported automatically.

Invoke skills as `$gitlab`, `$walkthrough`, `$ticket-log`, etc. The imported
skill-creation capability is named `$skill-creator-synced` to avoid colliding with
the built-in `$skill-creator`. Browser, desktop, Google Workspace, memory, and
briefing skills require their corresponding connected tools; instructions do not
install those integrations. Service-restricted synced skills have original
Codex workflows rather than redistributed service assets. Ponytail skills retain
their MIT notices; Claude-only plugin UI and Band hooks are not installed.

Claude skills remain in `.claude/skills`. Codex adaptations live in
`.agents/skills`; keep both versions aligned when changing a custom workflow.
The ticket effort implementation is shared through a relative symlink. Add
`--codex-sessions "${CODEX_HOME:-$HOME/.codex}/sessions"` to include Codex human
prompt events without counting duplicate message representations or tool output.
Codex logs supply prompt activity and first mentions; they do not prove code edits
or planning transitions. Skill-specific Codex state defaults remain under
`~/.codex`; the shared global instructions retain their original Claude paths
verbatim. Existing Claude state is not moved.

The supplied Make targets use the standard `~/.codex` layout. For a custom
`CODEX_HOME`, install the instruction/hook files there and run
`python3 scripts/setup-codex.py --codex-home "$CODEX_HOME"`; user skills remain in
`~/.agents/skills`. Voice, spinner text, cleanup windows, and Claude auto-mode
settings are host-specific and are not translated into unrelated Codex settings.

References: [Codex skills](https://learn.chatgpt.com/docs/build-skills),
[configuration](https://learn.chatgpt.com/docs/config-file/config-reference),
[MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), and
[hooks](https://learn.chatgpt.com/docs/hooks).

## Repository layout

| Directory | Purpose |
| --- | --- |
| `shell` | Shared shell entrypoint (`.shellrc.sh`, `.profile`), aliases, functions, editor/linter configs |
| `shell_bash_fedora` | Fedora Bash setup (`.bashrc`, `.bash_profile`, `.bashrc.d`) |
| `shell_zsh` | macOS Zsh setup (`.zshrc`, `.zprofile`) |
| `shell_cloud_ru` | Work-only cloud.ru shell and Git configuration |
| `shell_yandex` | Yandex work Mac profile: shell aliases, Arc hooks, OpenCode commands |
| `private_files` | Tracked `private.sh.example` and ignored real `private.sh` |
| `ai_agents` | Claude Code, Codex, and OpenCode configs, skills, and the OpenCode model catalog |
| `kitty` | Kitty terminal configuration and themes |
| `alacritty` | Alacritty terminal configuration |
| `iterm2` | iTerm2 profiles and themes (macOS) |
| `aerospace` | AeroSpace tiling window manager config (macOS) |
| `qtile` | Qtile window manager and Rofi configuration (Linux) |
| `starship` | Starship prompt and theme switcher |
| `tmux` | tmux configuration |
| `vim` | Vim configuration |
| `herdr` | Herdr configuration |
| `rustyvibes` | RustyVibes keyboard sounds script and soundpacks |

Supporting files: `scripts/` holds maintenance helpers (`reconcile-profile.py`,
`setup-codex.py`), `tests/` holds isolated regression checks, and `backup.sh`
implements the backup targets.

## Targets

Run `make help` for the current list.

### Profiles

| Target | Includes | Use for |
| --- | --- | --- |
| `common` | `shell starship tmux vim kitty rustyvibes private_files herdr ai_agents` | Shared setup on every machine |
| `fedora` | `common` + `shell_bash_fedora` | Fedora workstation |
| `fedora_desktop` | `fedora` + `desktop` + `terminals` | Fedora with Qtile and both terminals |
| `macbook` | `common` + `shell_zsh` + `aerospace` | macOS laptop |
| `yandex_macbook` | `macbook` + `shell_yandex` | macOS laptop with Yandex work config |
| `cloud_ru` | `common` + `shell_cloud_ru` | cloud.ru work machine |

### Groups

| Target | Includes | Use for |
| --- | --- | --- |
| `base` | `shell tmux vim starship private_files` | Text-only shell essentials |
| `terminals` | `kitty alacritty` | Terminal emulators |
| `agents` | `ai_agents` | Claude Code, Codex, and OpenCode |
| `extras` | `herdr rustyvibes` | Optional tools |
| `desktop` | `qtile` | Qtile window manager and Rofi |

### Individual packages

Every directory in the layout table is also a target:

```text
aerospace ai_agents alacritty herdr iterm2 kitty private_files qtile
rustyvibes shell shell_bash_fedora shell_cloud_ru shell_yandex
shell_zsh starship tmux vim
```

### Utility targets

| Target | Action |
| --- | --- |
| `help` | Show targets and what they include |
| `update` | Re-stow the profile or group stored in `.current-profile` |
| `dry-run PROFILE=...` | Preview a profile without changing symlinks or state |
| `reconcile PROFILE=...` | Switch profiles and remove links for packages the new profile excludes |
| `unstow` | Remove symlinks for all packages |
| `all` | Stow every package |
| `backup` | Move existing configs into a unique `~/.dotfiles-backup.*` directory |
| `backup-copy` | Copy existing configs instead of moving them |
| `codex-setup` | Stow `ai_agents`, then merge missing Codex defaults and install hooks |
| `codex-mcp` | Import local Claude HTTP MCP declarations as Codex entries |
| `codex-doctor` | Show the Codex version and MCP configuration |
| `check` | Run isolated regression checks with Python `unittest` |
