# NOTE: to add a new stow target:
# 1) add the directory to STOW_DIRS
# 2) add the directory to the required group of configurations below (e.g. COMMON_TARGETS)

# Define the targets that correspond to directories
STOW_DIRS := aerospace ai_agents alacritty iterm2 kitty shell sqlite shell_bash_fedora shell_yandex shell_cloud_ru starship tmux vim shell_zsh private_files rustyvibes qtile herdr

# Define groups of configurations
COMMON_TARGETS := shell sqlite starship tmux vim kitty rustyvibes private_files herdr ai_agents
FEDORA_TARGETS := common shell_bash_fedora
MACBOOK_TARGETS := common shell_zsh aerospace
YANDEX_MACBOOK_TARGETS := macbook shell_yandex
CLOUD_RU_TARGETS := common shell_cloud_ru
FEDORA_DESKTOP_TARGETS := fedora desktop terminals

# Smaller reusable groups (can be stowed on their own)
BASE_TARGETS := shell sqlite tmux herdr vim starship private_files
TERMINALS_TARGETS := kitty alacritty
AGENTS_TARGETS := ai_agents
EXTRAS_TARGETS := rustyvibes
DESKTOP_TARGETS := qtile
CURRENT_PROFILE := .current-profile
# Preserve the historical parent-directory destination; allow explicit overrides.
STOW_TARGET ?= $(abspath ..)
STOW_FLAGS ?= --ignore='(^|/)(README[^/]*|\.DS_Store|[^/]*\.example)$$'


# Default target when running just 'make'
.PHONY: default
default:
	@echo "Please specify a target: fedora, fedora_desktop, macbook, yandex_macbook, cloud_ru, common"
	@echo "Or a group: base, terminals, agents, extras, desktop"
	@echo "Or a specific config: $(STOW_DIRS)"

update:
	@$(MAKE) $(shell cat $(CURRENT_PROFILE) || echo "update_fail")

update_fail:
	@echo "'$(CURRENT_PROFILE)' file doesn't exist"

# Define phony targets to avoid conflicts with directory names
.PHONY: $(STOW_DIRS) common fedora fedora_desktop macbook yandex_macbook cloud_ru
.PHONY: base terminals agents extras desktop backup all

# Rule for all stow directories - automatically generated
$(filter-out ai_agents,$(STOW_DIRS)):
	stow $(STOW_FLAGS) --target="$(STOW_TARGET)" -R $@


# Keep writable Codex runtime config outside the checkout on fresh installs.
ai_agents:
	@mkdir -p "$(STOW_TARGET)/.codex"
	stow $(STOW_FLAGS) --target="$(STOW_TARGET)" -R $@

# Rule for unstowing all directories
unstow:
	stow $(STOW_FLAGS) --target="$(STOW_TARGET)" -D $(STOW_DIRS)

# Special case for backup which uses a script
backup:
	./backup.sh

# Meta targets
common: $(COMMON_TARGETS)
	@echo 'common' > $(CURRENT_PROFILE)

fedora: $(FEDORA_TARGETS)
	@echo 'fedora' > $(CURRENT_PROFILE)

macbook: $(MACBOOK_TARGETS)
	@echo 'macbook' > $(CURRENT_PROFILE)

yandex_macbook: $(YANDEX_MACBOOK_TARGETS)
	@echo 'yandex_macbook' > $(CURRENT_PROFILE)

cloud_ru: $(CLOUD_RU_TARGETS)
	@echo 'cloud_ru' > $(CURRENT_PROFILE)

fedora_desktop: $(FEDORA_DESKTOP_TARGETS)
	@echo 'fedora_desktop' > $(CURRENT_PROFILE)

# Granular groups
base: $(BASE_TARGETS)
	@echo 'base' > $(CURRENT_PROFILE)

terminals: $(TERMINALS_TARGETS)
	@echo 'terminals' > $(CURRENT_PROFILE)

agents: $(AGENTS_TARGETS)
	@echo 'agents' > $(CURRENT_PROFILE)

extras: $(EXTRAS_TARGETS)
	@echo 'extras' > $(CURRENT_PROFILE)

desktop: $(DESKTOP_TARGETS)
	@echo 'desktop' > $(CURRENT_PROFILE)

# Install everything
all: $(STOW_DIRS)

# Show help
.PHONY: help update update_fail unstow dry-run check backup-copy reconcile
help:
	@echo "Available targets:"
	@echo "  update          - Re-stow files as per last target picked (stored in $(CURRENT_PROFILE))"
	@echo "  fedora          - Setup for Fedora ($(FEDORA_TARGETS))"
	@echo "  fedora_desktop  - Fedora with the Qtile desktop and both terminals ($(FEDORA_DESKTOP_TARGETS))"
	@echo "  macbook         - Setup for MacBook ($(MACBOOK_TARGETS))"
	@echo "  yandex_macbook  - Setup for Yandex MacBook ($(YANDEX_MACBOOK_TARGETS))"
	@echo "  cloud_ru        - Setup for cloud.ru server ($(CLOUD_RU_TARGETS))"
	@echo "  common          - Common configurations ($(COMMON_TARGETS))"
	@echo "  base            - Shell, sqlite, tmux, herdr, vim, starship and private files ($(BASE_TARGETS))"
	@echo "  terminals       - Kitty and Alacritty ($(TERMINALS_TARGETS))"
	@echo "  agents          - AI agent configs ($(AGENTS_TARGETS))"
	@echo "  extras          - RustyVibes ($(EXTRAS_TARGETS))"
	@echo "  desktop         - Qtile window manager and Rofi ($(DESKTOP_TARGETS))"
	@echo "  all             - Install everything"
	@echo "  unstow          - Remove all dotfile symlinks"
	@echo "  backup          - Run backup script"
	@echo "  dry-run PROFILE=common - Preview a profile without writing state"
	@echo "  reconcile PROFILE=... - Explicitly remove obsolete profile links"
	@echo "  backup-copy     - Copy configs without moving them"
	@echo "  codex-setup     - Install instructions/skills and merge Codex defaults"
	@echo "  codex-mcp       - Import local Claude HTTP MCP server declarations"
	@echo "  codex-doctor    - Show Codex version and MCP configuration"
	@echo "  check           - Run isolated regression checks"
	@echo "Individual configs: $(STOW_DIRS)"

# Simulate a profile without changing symlinks or saved profile state.
PROFILE ?= common
dry-run:
	python3 scripts/reconcile-profile.py "$(PROFILE)" "$(STOW_TARGET)" "$(CURRENT_PROFILE)" --dry-run

backup-copy:
	./backup.sh --copy

check:
	python3 -m unittest discover -s tests -v

# Explicitly remove packages from the saved profile that the next one excludes.
reconcile:
	python3 scripts/reconcile-profile.py "$(PROFILE)" "$(STOW_TARGET)" "$(CURRENT_PROFILE)"

# Configuration is merged only when explicitly requested, never during plain stow.
.PHONY: codex-setup codex-mcp codex-doctor
codex-setup: ai_agents
	python3 scripts/setup-codex.py --codex-home "$(STOW_TARGET)/.codex"

codex-mcp:
	python3 scripts/setup-codex.py --codex-home "$(STOW_TARGET)/.codex" --import-claude-mcp

codex-doctor:
	@command -v codex >/dev/null || { echo "Install the Codex CLI first"; exit 1; }
	codex --version
	codex mcp list
