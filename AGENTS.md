# DOTFILES

macOS **and** Arch Linux (Omarchy, or CachyOS with KDE Plasma) dev environment via GNU Stow + a `dotfiles` CLI.
Shell: fish on both (zsh is macOS-only legacy). Packages via Homebrew on macOS,
pacman/yay on Linux. Skills live in a **separate repo**
([prezus/skills](https://github.com/prezus/skills)) and are symlinked in.

> **Agents:** this file is the map. Each substantial app under `home/.config/`
> has its own `AGENTS.md` with local detail. Make changes via the paths in
> **WHERE TO LOOK**, respect **ANTI-PATTERNS**, and never edit `~` directly.

## STRUCTURE

```
dotfiles/
├── dotfiles                  # bash SHIM: installs pinned Blood, builds cli/, execs it (else src/cli.ts)
├── cli/                      # the CLI, in Blood
│   ├── package.blood         #   entry, dependencies, pinned compiler (toolchain.sha256: its checksums)
│   ├── main.blood            #   argument handling + run_command
│   ├── commands/             #   table.blood (help + completions), one file per command
│   ├── lib/                  #   machine (paths), exec (subprocess + PATH threading), screen, stow plan
│   └── tui/                  #   the ONLY code that knows the terminal UI library
├── src/                      # the same CLI in TypeScript, run by bun: the FALLBACK
│   ├── cli.ts                #   COMMANDS table — single source of truth for help + completions
│   ├── commands/             #   one module per subcommand; doctor/ has checks|fixes|view|plain
│   ├── lib/                  #   env, exec (subprocess + PATH threading), fs, brew, stow, steps
│   │   └── keyboard/         #   `dotfiles keys` — evdev reader, chord model, visualizer page
│   └── tui/                  #   the ONLY OpenTUI-aware code (renderer, theme, pickers)
├── home/                     # SHARED stow package — correct on both platforms
│   ├── .gitconfig            #   (+ an optional include of the platform overlay)
│   ├── .claude/settings.json #   Claude Code user settings — the ONLY file we own in ~/.claude
│   ├── .pi/agent/            #   Pi settings.json, themes/, extension config
│   └── .config/
│       ├── fish/             # Fish shell (AGENTS.md) — conf.d/ + fisher plugins
│       ├── zed/              # Editor (AGENTS.md) — LSP/formatter/theme
│       ├── nvim/             # Neovim: init.lua + lazy-lock.json (lazy.nvim)
│       ├── starship/         # prompt
│       ├── rex/              # Rex multiplexer: init.lua (keys, modes, actions)
│       ├── mise/ git/ ripgrep/ opencode/ gh/
├── home-darwin/              # macOS-only overlay
│   ├── .zshrc .zprofile .zshenv .profile
│   ├── .config/{aerospace,ghostty,git,fish}/
│   └── Library/LaunchAgents/  # stowed per file; launchd loads them at login
├── home-linux/               # Linux-only overlay, every distro
│   └── .config/{ghostty,git,fish,pipewire}/
├── home-omarchy/             # Omarchy only, over home-linux
│   └── .config/{hypr,omarchy,fish}/
├── home-cachyos/             # CachyOS only, over home-linux
│   └── .config/{fish,ghostty}/
├── packages/
│   ├── bundle                # Brewfile (brew/cask/tap/go/cargo) — macOS
│   ├── bundle.ignore         # installed-but-intentionally-untracked (drift-check excludes)
│   ├── arch.txt aur.txt      # pacman / yay manifests — Linux
│   ├── arch.ignore           # same role as bundle.ignore, for pacman
│   ├── rust.txt              # rustup toolchains/components/targets (`dotfiles rust`)
│   ├── cargo.txt go.txt      # crates + go tools, BOTH platforms (`dotfiles lang-tools`)
│   ├── pwsh.txt              # PowerShell modules (PSGallery, CurrentUser scope) — macOS only, same command
│   └── bun-global.txt        # JS-only global CLIs with no native package
├── tools/oxlint/             # linter, its rules, and the types extensions are checked against — see LINTING
├── .githooks/ .gitleaks.toml # secret scan on commit + push, lint on commit — see GIT WORKFLOW
├── AGENTS.md README.md INSTALL.md   # this file + human docs + dotfiles spec
└── .gitignore
```

## WHERE TO LOOK

| Task | Location / Command |
|------|--------------------|
| Add a CLI tool (macOS) | add `brew "x"` / `cask "x"` to `packages/bundle` |
| Add a CLI tool (Linux) | add the bare name to `packages/arch.txt` (or `aur.txt`) |
| Add a JS global with **no** native package | add to `packages/bun-global.txt` (installed by `dotfiles bun`) |
| Add a cargo crate or go tool | `packages/cargo.txt` / `packages/go.txt` — cross-platform, NOT the Brewfile |
| Add a PowerShell module (macOS only) | `packages/pwsh.txt` — top-level names only; dependencies follow. `dotfiles lang-tools` installs, `dotfiles update` → Language tools upgrades and prunes old versions, doctor reports missing + untracked |
| Find out what a key actually sends | `dotfiles keys` (`--raw` on Linux reads below the compositor) |
| Compare two machines' shortcuts | `dotfiles keys record <name>` on each, then `dotfiles keys diff <a> <b>` |
| Silence a package in the drift check | add a glob to `packages/bundle.ignore` — only for things that must NEVER be tracked |
| VS Code extension | **never here** — it's VS Code Settings Sync (sign in) |
| Shell alias / abbr (fish) | `home/.config/fish/conf.d/zz-aliases.fish` |
| Shell env var / PATH (fish) | `home/.config/fish/conf.d/env.fish` / `paths.fish` |
| Fish plugin | `home/.config/fish/fish_plugins` (fisher) |
| Zsh config | `home/.zshrc` (being migrated to fish) |
| ESP32 / Xtensa toolchain env | `home/.config/fish/conf.d/esp32.fish` + `home/.config/esp32/env.sh` (espup installs it but wires nothing — nobody sources `~/export-esp.sh`) |
| Prompt | `home/.config/starship/starship.toml` (both shells) |
| Git identity / signing | `home/.gitconfig` |
| Git worktrees (`<repo>/.bare` + one folder per branch, after dmmulroy; ordinary clones must be converted first) | `home/.local/bin/git-wt` (`git wt clone/add/review/remove/convert`); fish shortcuts `wt wtd wtcd wtl wtr wtp` in `home/.config/fish/conf.d/worktrees.fish`; Pi's `/worktrees` in `home/.pi/agent/extensions/worktrees.ts` (opens new worktrees in a Rex tab running pi). All three go through `git wt`. Agents can't run `git worktree add` (they put it in temp folders): `guard.ts` refuses it for Pi and OpenCode, `home/.claude/hooks/worktree-guard.ts` for Claude Code. Agents use the `worktrees` skill in `~/Projects/skills`. `worktree.useRelativePaths` is set in `home/.gitconfig`. Never convert this repo or the skills repo: stow and skill links point into them |
| SSH config (1Password agent + compat) | **`dotfiles ssh`** — NOT committed (see `src/commands/ssh.ts`) |
| Which SSH hosts negotiate post-quantum KEX | `ssh-pq-check [host…]` (`home/.local/bin/`) — reads `~/.ssh/known_hosts` at run time, stops at key exchange (no login) |
| Neovim plugin/keymap | `home/.config/nvim/` (init.lua; full config not vendored) |
| Rex keys / actions / modes | `home/.config/rex/init.lua` (Lua; `require` siblings). Not watched — `rex config check`, then `rex config reload`. Runtime state is in `~/Library/Application Support/rex`, never here |
| Which programs Rex restarts in their panes after a server restart | Rex ships rules for Claude Code, pi and others; omp's is `home/.config/rex/omp-resume.lua`. An omp started with a flag it doesn't list is not resumed. Why a pane isn't trusted: `rex block call -b "$REX_BLOCK" program_resume_records` |
| Rex tab names ("repo · branch") and new-session names ("repo", once, until an agent or you rename it) | `home/.config/rex/tab-names.lua` — a `rex do --all` event script, since init.lua is never sent events. Kept running by `home-darwin/Library/LaunchAgents/local.rex-tab-names.plist`; stow links it, launchd loads it at login (first time: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.rex-tab-names.plist`) |
| Move a pi session to scourge (or another Rex host) so it outlives the Mac | Rex palette **Transfer pi Session to Host…**, or `/transfer [host]` in pi. Rex half: `home/.config/rex/transfer_pi_session/` (copied from dmmulroy; read its `README.md`; unit tests `rex do ~/.config/rex/transfer_pi_session/tests/run.lua`, real run `tests/e2e.sh scourge`). pi half: `home/.pi/agent/extensions/rex-transfer.ts`. Hosts are Rex's own list, not tracked: `rex hosts add scourge https://scourge.<tailnet>.ts.net` |
| ssh to a Rex host that has no tailnet sshd (`ssh scourge.rex`, also git/rsync/scp) | `Host *.rex` in the `dotfiles ssh` block (`src/commands/ssh.ts`) → `home/.local/bin/rex-ssh-proxy`: a `rex forward` to the host's localhost:22, held in a `ssh-tunnels` session there |
| Rex 25/75 prompt split (cmd+shift+up over an agent: a shell above it, a quarter of its height; other panes split evenly) | `home/.config/rex/splits.lua` (action + binding) and `home/.config/rex/prompt-split.lua` — the app balances new splits to 50/50 and init.lua has no timers, so this `rex do --all` script resets a new `prompt`-labelled pane to 25%. Kept running by `home-darwin/Library/LaunchAgents/local.rex-prompt-split.plist` (first time: `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.rex-prompt-split.plist`) |
| Tiling WM (macOS) | `home-darwin/.config/aerospace/aerospace.toml` |
| Tiling WM (Omarchy) | `home-omarchy/.config/hypr/bindings.lua` — mirrors the aerospace motion set |
| Something that differs per OS | the matching `home-darwin/` or `home-linux/` overlay — see PLATFORMS |
| Something that differs per Linux distro | `home-omarchy/` or `home-cachyos/`; packages in `packages/omarchy.txt`, `cachyos.txt`, `cachyos-aur.txt` |
| A skill | edit in **`~/Projects/skills`** (separate repo); vendored syncs happen there too (its `VENDORING.md`) |
| Pi agent config / plugins | `home/.pi/agent/`; plugins: `dotfiles pi {install,status,update,verify}` |
| Our own agent extensions (Pi, omp, OpenCode) | Written with Effect 4 (`home/.pi/README.md` → Extensions). `effect` is pinned in `package.json` to the version OpenCode gives its plugins. The rules in `secret-guard/guard.ts` and `known.ts` stay plain functions: Claude Code's hook loads them on matching Bash calls |
| Which agents `ccusage` counts | `home/.claude/ccusage.json` (where ccusage looks for it). It finds most agents itself, but not omp, which is listed there as a `pi` store |
| omp (oh-my-pi) extensions | `home/.omp/agent/extensions/` — omp loads Pi extensions but never scans `~/.pi`, so share one with a one-line re-export (`zed.ts`). Everything else in `~/.omp` is runtime state (credentials, sessions), ignored by default; un-ignore each new file in `.gitignore` |
|Which Stencil models omp may use|`enabledModels` in `~/.omp/agent/config.yml` (untracked, per machine): exact ids, because `anthropic/*` also matches Stencil's `stencil/anthropic/…`. It only hides models; `home/.omp/agent/extensions/stencil-allowlist.js` reads the same list and refuses the rest, `--model` and subagents included|
| Agent secret guardrails (what agents may run, what gets masked before the model sees it) | `home/.config/secret-guard/guard.ts` — the rules, shared by every agent; adapters only wire them in (Pi: `home/.pi/agent/extensions/secret-guard.ts`; which also asks in a floating Rex window, `rex.ts` + `window.ts` beside the rules; OpenCode: `home/.config/opencode/plugins/secret-guard/`, a v2 plugin the server autoloads from `plugins/` — listing it in `opencode.json` too loads it twice; it covers the Claude Agent provider too). Claude Code has no full adapter, only a hook for what is blocked outright (`git worktree add`, calling `op`). Values to mask by value: `bun ~/.config/secret-guard/learn.ts` (hashes only, in `~/.local/state/secret-guard/`). Tests: `bun run test` |
| OpenCode default model, subagents (`general`, `explore`, `reviewer`) and when to use them | `home/.config/opencode/opencode.json` (models, permissions) + `delegation.md` beside it (the rules, loaded via `instructions`). Don't add a global `~/.config/opencode/AGENTS.md`: OpenCode then stops reading `~/.claude/CLAUDE.md` |
| Remote MCP servers for every agent | `home/.pi/agent/mcp.json` is the manifest (Pi reads it via stow); `dotfiles mcp install` mirrors its bare-URL entries into Claude Code (user scope) and Codex, whose configs are untracked. Entries with `headers`/`oauth`/`env`/`command` are refused, since the repo is public; sign-in stays per client. `executor` (`executor.decepticon.io`) is the one gateway: hosted tools are added there, not per client |
| Firecrawl (scrape, crawl, map for agents) | the `firecrawl-local` CLI, not MCP: `packages/cargo.txt` installs it, the `firecrawl-local` skill in `~/Projects/skills` tells agents how to use it. Firecrawl Cloud is off: `FIRECRAWL_CLOUD=off` in `home/.config/fish/conf.d/env.fish`, and in the skill's commands for agents that don't run through fish. Don't run `firecrawl-local init`: it adds an MCP server to every client |
| Claude Code settings (model, theme, enabled plugins, hooks) | `home/.claude/settings.json` — stowed per-file into a real `~/.claude`. `~/.claude.json` (OAuth account, per-project state) and `plugins/` are Claude Code's, never tracked |
| Opt-in macOS quarantine cleanup | `unquarantine/` (its own Blood program, so Login Items and the Downloads permission name it, not bash); installer `cli/commands/unquarantine.blood`; `dotfiles unquarantine {install,status,uninstall}`. Blood only, not in `src/`. Rebuilding loses the Downloads permission, so it builds only after a source change |
| Homelab / tailnet DNS on the Mac (Twingate + Tailscale) | `config/resolver/` (one file per domain → `/etc/resolver/`), `bin/resolver-install`; `dotfiles resolver {install,status,uninstall}`. Twingate keeps the default resolver (work), so Tailscale DNS is off; homelab domains go to CoreDNS, the tailnet to MagicDNS |
| Wire a new machine | `dotfiles init` |

## CONVENTIONS

- **Stow owns `~`.** Files under `home/` mirror `$HOME`; stow creates the symlinks.
  Add a file under `home/`, then `dotfiles stow`.
- **A path lives in exactly ONE stow package.** `home/` iff its whole content is
  correct on both platforms; otherwise both overlays. The planner reports an
  `overlay-collision` conflict if you get this wrong, before stow runs.
- **Packages: the platform's native manager first.** macOS → `packages/bundle`
  (Homebrew); Linux → `packages/arch.txt` / `aur.txt` (pacman/yay). Only JS-only
  tools without a native package go in `bun-global.txt`. Both platforms get fish
  completions from their package manager's vendor completions dir.
- **Skills are not stored here.** They live in `prezus/skills` and are symlinked
  (`~/.agents/skills` + `~/.claude/skills`) by `dotfiles skills install`.
- **SSH + secrets are generated/local, not committed.** `dotfiles ssh` writes a
  managed block; keys live in 1Password.
- **Idempotency:** every `dotfiles` step is safe to re-run.
- **No hardcoded paths** in scripts — use `$DOTFILES_DIR`, `$HOME`, `$SKILLS_REPO`.

## GIT WORKFLOW

- **"Commit" means commit AND push.** When asked to commit, commit to the current
  branch and `git push` it in the same step. Work lands on `main`.
- **No pull requests.** Single-user repo, no CI, `main` unprotected: a PR is only
  overhead. Don't open one or suggest one; don't create a feature branch unless asked.
- **The repo is PUBLIC.** `.githooks/` runs gitleaks with `.gitleaks.toml` on every
  commit (staged files) and every push (each new commit). The config adds
  secret-only files (`.env`, keys, `auth.json`, …) and home-network details
  (RFC 1918 addresses, tailnet names) to gitleaks' default credential rules.
  The hooks run once `core.hooksPath` is set **locally** (`dotfiles init`, or
  `dotfiles doctor` → repo hooks). They fail closed if gitleaks is missing.
- **A block is a finding, not an obstacle.** Remove the value. Allowlist a path in
  `.gitleaks.toml` only when the file can't work without it (as with
  `config/resolver/`), and say so in the commit.

## LINTING

Our rules are global: `oxlint` (`home/.local/bin/oxlint`) runs them in any folder, with the Effect rules
where the code imports Effect. It ignores the project's own Oxlint and config, and the project's `lint`
script ignores it. Everything is an error, never a warning.

In this repo, `bun run lint` (or `oxlint`) also type-checks `src/` and our agent extensions, in under a
second; the pre-commit hook runs it on the staged TypeScript.

- **Where things are.** The global rules: `tools/oxlint/rules/` (`base.json`, `effect.json`); this repo's
  exceptions: `.oxlintrc.json`. Tools and the Pi/OpenCode types: `tools/oxlint/`, with its own
  `package.json`, so machines that only run the extensions don't install them.
- **Don't put the rules in `~/.oxlintrc.json`**, though Oxlint would find it there: every project
  without a config of its own would then fail with "Unknown plugin", since only the Effect build of
  Oxlint knows those rules.
- **Whose rules.** `effecttsgo/*` is Effect's own checker, with the severities Julius Marminge uses in
  T3 Code; `t3code/*` are his custom rules, copied unchanged (MIT). `anti-slop/*` is dmmulroy's:
  no `unknown`/`object` inputs, no unexplained casts, no faked modules in tests (extended here to
  bun's `mock.module`).
- **Off on purpose:** rules that need Effect's platform package or a T3 Code service, their import
  naming, and their 4-line comment limit. Outside Effect code, `console`, `Date` and timers are fine.
- **Exceptions need a reason:** `// oxlint-disable-next-line <rule> -- why`. An unused one is an error.
- **Upgrading:** `@effect/tsgo` supports only certain versions of Oxlint, tsgolint and TypeScript
  (listed in its README), so move them together. Pi's and OpenCode's types follow the installed versions.

## PLATFORMS

`src/lib/platform.ts` answers *which machine*; `src/lib/env.ts` answers *where is
the file*. **No third module branches on platform to build a path.** Importing
`IS_DARWIN` to pick a command to spawn is fine; importing it to join a path is not.

- **Linux distros: one overlay each, over home-linux.** `env.ts` stows
  `home-omarchy` or `home-cachyos` (by `/etc/os-release` ID) before `home-linux`
  and `home`; plain Arch gets neither. Same for packages: `arch.txt`/`aur.txt` for
  all, plus `<distro>.txt` / `<distro>-aur.txt`. The baseline the drift check
  subtracts is Omarchy's install manifests, or `packages/cachyos.baseline` (what
  the CachyOS installer put on scourge; regenerate after a reinstall).
- **CachyOS: follow its defaults.** KDE settings are not tracked here, and
  CachyOS's fish setup is sourced first (`home-cachyos/.config/fish/conf.d/00-cachyos.fish`)
  so ours layers on top. Ghostty: nothing ships a config there, so
  `home-cachyos/.config/ghostty/config` just includes home-linux's `personal.conf`.
- **Omarchy: own the override, not the default.** A file enters the repo only if Omarchy
  ships it as an empty user-override stub (`hypr/*.lua`, `omarchy/shell.json`) or
  does not ship it at all. Files Omarchy ships as working defaults *with an
  include mechanism* (`ghostty/config`, `foot/foot.ini`) stay unowned — `dotfiles
  omarchy-includes` appends one managed include line instead.
- **Omarchy: `omarchy refresh config <path>` overwrites the file with the package
  default**, and `cp -f` follows a stow symlink, so it writes THROUGH the link
  into the repo. The symlink survives; the change shows up in `git diff` and
  `git checkout --` undoes it. That is why the policy is detection, not
  prevention — making tracked files read-only would be worse, since `cp -f`
  unlinks and recreates on a permission failure.
- **Never delete another provider's skills.** Omarchy plants real directories of
  symlinks in `~/.agents/skills`, `~/.claude/skills` and `~/.pi/agent/skills`.
  `dotfiles skills install` detects that and MERGES (per-skill links alongside
  theirs) rather than replacing. It never removes an entry it did not create.
- **`fish_add_path` silently skips a directory that does not exist**, so the
  `/opt/homebrew/*` lines in the shared `paths.fish` are inert on Linux. Don't
  add a `uname` test for them. `fish_user_paths` is UNIVERSAL, though, so a stale
  entry outlives the file that added it — bump `__dotfiles_paths_generation`.

## ANTI-PATTERNS

- Editing `~/.config/*` or `~/.zshrc` directly — changes are lost / diverge from the repo until stowed.
- Running `omarchy refresh config <tracked path>` — it reverts the repo copy. To
  adopt a new upstream default, diff `/usr/share/omarchy/config/<path>` by hand.
- Putting a `theme =` line in `home-linux/.config/ghostty/personal.conf` — on Omarchy it is
  included after omarchy's theme include and would override it, making
  `omarchy theme set` appear to do nothing.
- **NEVER commit a `vscode "…"` line to `packages/bundle`** — extensions come from VS Code
  Settings Sync, always, no exceptions. `brew bundle dump` emits one line per installed
  extension (currently ~25 on this machine), so **every** dump must be stripped before
  it's committed — see NOTES for the command.
- Committing skill files into this repo — they belong in `prezus/skills`.
- Committing `~/.ssh/config`, keys, or secrets — SSH is `dotfiles ssh`-managed; keys are in 1Password.
- `git commit --no-verify` / `git push --no-verify`, or a global `core.hooksPath` —
  the first skips the secret scan; the second is global git config, which this repo doesn't set.
- Adding anything under `home/.claude/` beyond authored config (`settings.json`, and
  later `CLAUDE.md`, `keybindings.json`, `commands/`, `agents/`, `hooks/` if they appear).
  `.gitignore` denies the directory by default — un-ignore the new file explicitly.
  `plugins/installed_plugins.json` carries absolute install paths and is rewritten by
  Claude Code; the `enabledPlugins` map in `settings.json` is the intent it derives from.
- Appending completions/inits to `config.fish` — use `conf.d/` (auto-sourced) or `completions/`.
- Putting a JS tool in `bun-global.txt` when a brew formula exists — prefer brew.
- Committing fisher-managed `functions/`/`completions/` — they're gitignored, restored by `fisher update`.

## COMMANDS (`dotfiles`)

```
dotfiles                 Opens the DASHBOARD — machine status + every command one key away.
                         Piped, redirected, under CI or --plain it prints help instead.
dotfiles init            Full setup: brew → rust → packages → bun → Plannotator → stow → hooks → mise → Pi → MCP → ssh → fish → skills
dotfiles update          Multi-select: repos / brew / language tools / re-stow / Pi plugins
                         --all or --only=repos,brew for non-interactive runs
dotfiles doctor          Health check. Interactive panel on a tty (⏎ fixes the selected
                         warning in place); plain lines when piped or --plain.
                         Exits 1 on a critical failure, so it works as a gate.
dotfiles brew            Homebrew + `brew bundle` packages/bundle — init's brew steps
                         alone, and the escape hatch when they fail inside the dashboard.
dotfiles stow            Re-symlink home/ → $HOME. --dry-run previews, --adopt on an
                         existing machine. Conflicts are named before stow is run.
dotfiles ssh             Write the 1Password-agent + legacy-compat block into ~/.ssh/config
dotfiles bun             Install JS globals from packages/bun-global.txt
dotfiles plannotator     Install the Plannotator CLI to ~/.local/bin
dotfiles unquarantine    Opt-in macOS quarantine cleaner: action menu, or install | status | uninstall
                         Not enabled by init/stow. Builds unquarantine/ and runs it from launchd.
dotfiles resolver        Opt-in macOS: /etc/resolver files from config/resolver/ + Tailscale DNS off
                         (install | status | uninstall; needs sudo). Not part of init.
dotfiles rust            rustup toolchains/targets from packages/rust.txt (+ ESP)
dotfiles fish            Default login shell + fisher plugins + tool completions
dotfiles skills          install | status   (links from prezus/skills; syncing lives in that repo)
dotfiles pi              install | update | status | verify   (exact pins in Pi settings)
dotfiles mcp             install | status   (Pi's mcp.json → Claude Code + Codex)
dotfiles check-packages / retry-failed / edit
```

Every command honours `NO_COLOR`, `CI` and `--plain`, and emits no escape
sequences when piped.

## KEY DECISIONS (context for changes)

- **Skills in a separate repo**, symlinked — one source of truth, works across all 5 agents (Claude Code/Codex/Cursor/OpenCode/Pi). See `prezus/skills/VENDORING.md`.
- **brew vs bun split** — brew for anything with a formula (auto-completions); bun only for JS-only tools (`bun-global.txt`). npm globals are eliminated.
- **Node.js is managed by mise on both platforms**, not Homebrew. The tracked default
  lives in `home/.config/mise/config.toml`; `mise install` runs after stow during init.
  Per-project `.node-version` files override it because the config explicitly enables
  `idiomatic_version_file_enable_tools = ["node"]`. Vite+ is not installed globally;
  projects that use it declare `vite-plus` locally.
  - **`brew "node"` is deliberately NOT in `packages/bundle`, but IS installed and can't
    be removed.** Several formulae depend on it (`mongosh`,
    `prettier`, `typescript`, `tailwindcss`, `jupyterlab`, …), and `brew uninstall node`
    refuses. Those CLIs hardcode `#!/opt/homebrew/opt/node/bin/node`, so mise cannot satisfy
    their dependency and changing the project Node cannot break them. Strip `brew "node"`
    from any fresh `brew bundle dump`, same as the `vscode "…"` lines.
  - **PATH order decides which Node a shell runs.** mise's activation in
    `conf.d/zy-mise.fish` must remain the final PATH mutation so its shim outranks
    `/opt/homebrew/bin`. `dotfiles doctor` prints the resolved path and warns when the
    configured mise version does not own it.
- **Pi is managed by mise on both platforms**, like Node, not Homebrew or the AUR. One
  source (`pi = "latest"`, Pi's GitHub releases) keeps every machine on the same version,
  updates Pi alone (`mise upgrade pi`), and rolls back in one command (`mise use -g pi@X`)
  when a release breaks a pinned plugin. Homebrew lagged releases by about a day and
  shipped no fish completions for it. Don't re-add `brew "pi-coding-agent"`:
  two installs means PATH order decides which Pi runs, and the stale one wins silently.
  mise resolves `latest` once, at install; `dotfiles update` → Language tools runs
  `mise upgrade` so it doesn't freeze.
- **omp always runs its latest release, on both machines.** Homebrew (`can1357/tap/omp`) on
  macOS, mise on Linux. `dotfiles update` → Language tools also upgrades omp's plugins and, on
  scourge, the omp-cloud server (`omp-cloud update`). Don't pin any of them.
- **Claude Code, Pi, omp and OpenCode track releases the day they ship.** mise holds back releases
  younger than 24h (`minimum_release_age`); `minimum_release_age_excludes` in
  `home/.config/mise/config.toml` exempts `claude`, `pi`, `oh-my-pi` and `opencode` only, so the next
  `mise upgrade` takes them at once. On macOS Claude Code is the `claude-code@latest`
  cask, which is already the newest channel. Add another tool to the list only when
  something needs it ahead; everything else keeps the hold.
- **OpenCode is managed by mise too** (`opencode = "latest"`, npm `@opencode/cli`), not
  Homebrew. It was in both until 2026-10: mise's shim won on PATH, so the newer brew copy
  never ran. Don't re-add `brew "opencode"` (the `opencode-desktop` cask is the separate
  Desktop app and stays). It is exempt from mise's 24h release hold (see above), so a
  release lands the day it ships.
- **1Password SSH** — no keygen; `dotfiles ssh` binds `IdentityAgent`; git signs via `op-ssh-sign`.
- **Two shells** — zsh is the current login shell; fish is being adopted (starship prompt shared, so both look identical). See `home/.config/fish/AGENTS.md`.

## NOTES

- **The CLI is Blood (`cli/`), built on each machine.** The `dotfiles` shim hashes the sources, builds
  into `~/.cache/dotfiles-cli/` when they changed, and execs the binary. Blood is pre-alpha and breaks
  often, so the compiler is pinned: `toolchain:` in `cli/package.blood` plus its archives' SHA-256 in
  `cli/toolchain.sha256`. **To upgrade:** change both, run `blood pkg update` in `cli/`, then `blood test`.
  A build that fails is not retried until the sources change (the message names the file to delete).
- **`src/` is the fallback.** The shim runs it with bun when Blood can't be installed or built, so a
  behaviour change belongs in both. **Keep the shim bash-3.2 compatible**: macOS ships 3.2 and the first
  `init` runs under it. Its stdout belongs to the CLI, and `__commands` must never start a build when an
  older binary exists, because fish calls it on every tab.
- **Blood layout.** Commands talk to three services so tests can replace them: `Vars` (the environment
  later steps can amend), `Screen` (output and child processes) and `std.sys.*`. Pass `keyboard: true`
  to `Screen.run` for a child that needs the user (sudo, chsh, $EDITOR). In the app every command runs in
  a window with its own terminal, and that flag sends the user's keys to it; without it the child reads
  end of file. Getting that wrong is a hang, not a cosmetic bug.
- **Working on it:** `~/.blood/toolchains/v<version>/blood test` in `cli/`. Write files with
  `write_file`, never `std.sys.Fs.write`: that one renames a new file into place and would replace a
  symlinked config with a plain file.
- **Adding a subcommand:** add it to `cli/commands/table.blood` and to `run_command` in `cli/main.blood`
  (and to `COMMANDS` in `src/cli.ts`). The table is the source for `help`, for the hidden `__commands`,
  and so for the fish completion.
- **In `src/`, `src/tui/` is the only OpenTUI-aware code**, plus `commands/doctor/view.tsx`. OpenTUI is
  pre-1.0 and pinned exactly; `checks.ts` and the rest of the data layer import none of it,
  so a breaking bump touches one directory.
- **Tests:** Run `blood test` in `cli/`, `bun run test` and `bun run lint` yourself; this single-user repo has
  no CI. Do not add tests by default. Add one for a reproduced regression, a destructive
  operation, an external contract, or a non-obvious invariant that types cannot express.
  Prefer one integration path over exhaustive unit examples. Do not test trivial formatting,
  mirror every implementation branch, or pin internal arrays and constants. A test written
  alongside an implementation does not prove that the chosen behavior matches the request.
  Prefer real temp files and processes over mocks when a test is justified.
- **Keyboard behaviour is a pure reducer** (`src/tui/interaction.ts`), not logic buried in a
  component. Components render state and perform intents; they decide nothing. This is what
  makes the interactive paths testable without a terminal — everything except drawing and
  restoring cooked mode, both of which are OpenTUI's.

- **Nothing renders an unbounded list.** Every screen used to draw all its rows —
  `rows.map`, doctor's 26 checks, a fixed 24-line output tail — so on a short terminal the
  row you needed to act on simply was not on screen. `src/tui/scroll.ts` owns list
  arithmetic: `windowFor` for cursor-driven lists and `fitWindow` for doctor, whose rows
  are **not** all one row tall because a failing check draws its `extra` detail lines too.
  The output pane uses libghostty's viewport and scrollback instead.
- **Resize is a subscription, not a read.** `useTerminalSize()`
  (`src/tui/use-terminal-size.ts`) drives screen layout and resizes the embedded libghostty
  grid. `exec.ts` separately resizes the child's PTY to the same dimensions; `lib/` reaches
  the pane through `TerminalSink` and does not import the UI layer.
- **Child output is a VT stream, not log lines.** `runInteractive` gives captured tools a
  PTY and sends its unmodified bytes through `TerminalSink`. `src/tui/terminal-session.ts`
  owns the pinned `libghostty-vt` adapter and projects its cell grid into OpenTUI. Keep ANSI,
  cursor movement, Unicode width and scrollback there. `exec.ts` must not parse terminal
  escapes, and the React pane must not reconstruct terminal state from strings.
- **OpenTUI selection copies through OSC52.** `home.tsx` keeps terminal rows selectable and
  copies each completed drag immediately; `clipboard.ts` also handles forwarded copy keys.
  Ghostty's native selection is unavailable while OpenTUI owns mouse reporting.
- **Mark a child `needsStdin: true` when it needs the USER's keyboard** — sudo, chsh,
  $EDITOR, the `curl | bash` installers. exec.ts then suspends any mounted UI around **that
  child alone** and gives the terminal straight back. Commands never call `withSuspendedUI`
  themselves: classifying at the command level was wrong, because `init` runs ten steps and
  only one wants a password. Getting the flag wrong is a hang, not a cosmetic bug.
- **`run()` vs `probe()`:** `probe()` for version checks and feature detection, where a
  missing binary is an expected answer (it yields exit 127). `run()` returns a `Result` and
  reserves `Err` for the process failing to start; a non-zero exit is ordinary data.
- `packages/bundle` is a `brew bundle dump` snapshot + a hand-added tail; re-dumping with
  `--force` overwrites hand edits, so review after. **Always strip VS Code extensions from
  a fresh dump** before committing:
  ```sh
  brew bundle dump --file=packages/bundle --force
  gsed -i '/^vscode "/d' packages/bundle    # or: sed -i '' '/^vscode "/d' packages/bundle
  ```
- **Origin, and why it still matters.** The first version of this CLI was a bash script
  adapted from [dmmulroy's `dot`](https://github.com/dmmulroy/.dotfiles). None of that code
  remains — it was deleted wholesale in the TypeScript rewrite — but some of its *assumptions*
  survived the port unexamined. A Cloudflare WARP workaround for a product not installed here
  rode along for months, ported verbatim and defended in a comment, before anyone asked
  whether the premise was ever true.
  **When something appears to solve a problem you have never had, run `git log -S '<string>'`
  and find out when it arrived before assuming it earns its place.** Candidates that came in
  with the adaptation and have never been re-justified: the `FISH_TOOL_COMPLETIONS` list and
  the legacy-host SSH stanza (`ssh-rsa` for every host). The SHA-1 KEX exception
  was narrowed to work subnets in an untracked `~/.ssh/config.d/legacy-kex`, included by `dotfiles ssh`.
  The ESP/Xtensa Rust toolchain used to be on that list and has now been through exactly this
  exercise: it turned out to be genuinely used (`~/Projects/esp32-genset`) but never actually
  wired — `.zshrc` sourced a `~/.config/esp32/env.sh` that had never existed, so the `[ -f ]`
  guard swallowed it silently for months. Re-justifying a thing can end in wiring it up
  properly rather than deleting it; the point is that somebody checked.
- OrbStack re-adds its own `~/.ssh/config` Include and completions — don't fight it. Stow
  no longer needs to: a path that blocks stow but whose bytes already match ours is
  **reclaimed** (the link is taken over, content unchanged). Our completions come from
  `<tool> completion fish`, i.e. from OrbStack's own binaries, so they match by construction.
  If OrbStack re-adds its links, the next `dotfiles stow` simply reclaims them again.
- **Generated completions stay gitignored, and `dotfiles doctor` watches them for drift.**
  They are machine-generated, so git cannot tell you when a tool upgrade has made them
  stale. doctor re-runs `<tool> completion fish` and compares, warning when the stored copy
  no longer matches — the visibility that committing ~58KB of generated fish would have
  bought, without the chore of re-resolving a stow conflict after every tool update.
- **No `brew "fisher"`.** fisher self-installs as a fish *function* and is what actually
  manages `fish_plugins`; a brew copy is redundant and can shadow it. `dotfiles doctor`
  checks fisher via `fish -c 'type -q fisher'`, not via brew.
- **`brew bundle install` runs on the REAL terminal, not in the output pane.** sudo reads
  its password from the *controlling* terminal, and a captured child's controlling terminal
  is the PTY `exec.ts` opened for the pane — so a cask with a `pkg` payload printed
  "Password:" somewhere nobody could see or answer, and the install hung until sudo timed
  out. It surfaced as a bare "Homebrew failed". The install pass therefore sets
  `needsStdin` (`src/commands/packages.ts`); the read-only `check` pass does not, since it
  never escalates. When Bundle's verbose check names pending casks, `src/lib/sudo.ts`
  warms the ticket first and keeps it alive — macOS expires it after five minutes, which
  is far shorter than a fresh bundle install. Counting every declared cask here is wrong:
  one outdated formula must not trigger a password prompt for all casks in the Brewfile.
  Losing the pane for the install pass is the trade.
- **Package drift has two directions**, and they're checked in two different places:
  - *bundle → not installed*: `dotfiles check-packages` (a thin `brew bundle check`). It
    walks the Brewfile and never enumerates the system, so it sees only this direction.
  - *installed → not in bundle*: `dotfiles doctor` → **Packages**. This is the silent
    direction — an ad-hoc `brew install` works fine here for months and is simply absent on
    the next machine. the `untracked-packages` check diffs a throwaway `brew bundle dump`
    against the bundle (**to a temp file** — never over `packages/bundle`, which carries
    hand edits). Intentional exclusions go in `packages/bundle.ignore`, one glob per line.
