// `dotfiles stow` — preview then apply.
//
// The plan is computed natively (src/lib/stow.ts); GNU Stow still performs the
// mutation. Previously a conflict produced stow's own wall of text and you went
// to read the man page; now the conflicting paths are named up front.
import { link, mkdtemp, readlink, realpath, rename, rmdir, symlink, unlink } from "node:fs/promises"
import { dirname, join } from "node:path"
import { DOTFILES_DIR, HOME, STOW_PACKAGES } from "../lib/env.ts"
import { IS_DARWIN } from "../lib/platform.ts"
import { commandExists, runInteractiveCode } from "../lib/exec.ts"
import { pathExists } from "../lib/fs.ts"
import { CONFLICT_REASON, planStowAll, type StowPlan } from "../lib/stow.ts"
import { printError, printInfo, printSuccess, printWarning } from "../lib/ui.ts"

export function summarize(plan: StowPlan): string {
  const parts = [`${plan.ok.length} already correct`]
  if (plan.create.length) parts.push(`${plan.create.length} to create`)
  if (plan.relink.length) parts.push(`${plan.relink.length} to relink`)
  if (plan.reclaim.length) parts.push(`${plan.reclaim.length} to reclaim`)
  if (plan.conflicts.length) parts.push(`${plan.conflicts.length} conflict(s)`)
  return parts.join(" · ")
}

function renderPlan(plan: StowPlan): void {
  printInfo(`Stowing home/ → ${HOME}  (${summarize(plan)})`)

  for (const action of plan.create) {
    printSuccess(`+ ${action.path}${action.folds ? "/  (folded)" : ""}`)
  }
  for (const action of plan.relink) {
    printWarning(`~ ${action.path} — currently → ${action.current}`)
  }
  for (const action of plan.reclaim) {
    printInfo(`↻ ${action.path} — identical content, taking ownership of the link`)
  }
  for (const action of plan.conflicts) {
    printError(`! ${action.path} — ${CONFLICT_REASON[action.reason] ?? action.reason}`)
  }
}

// Keep the originals until both overlay preparation and restow succeed.
async function reclaimAndStow(plan: StowPlan, adopt: boolean): Promise<number> {
  if (!plan.reclaim.length) return applyStow(adopt)

  const dir = await mkdtemp(join(HOME, ".dotfiles-reclaim-")).catch(() => null)
  if (!dir) {
    printError("could not create a backup directory for reclaim")
    return 1
  }
  const saved: { action: StowPlan["reclaim"][number]; backup: string; parent: string }[] = []
  let code = 1
  try {
    for (const action of plan.reclaim) {
      const backup = join(dir, String(saved.length))
      try {
        const parent = await realpath(dirname(action.link))
        await rename(action.link, backup)
        saved.push({ action, backup, parent })
      } catch {
        printError(`could not reclaim ${action.path}`)
        return 1
      }
    }
    code = await applyStow(adopt)
    return code
  } finally {
    let reclaimed = 0
    for (const { action, backup, parent } of saved) {
      try {
        // Stow can exit successfully while ignoring files such as .gitignore and *~.
        if (code === 0 && (await pathExists(action.link))) {
          reclaimed++
        } else {
          // Stow may have folded a parent or populated the path. Never replace a new entry.
          if ((await realpath(dirname(action.link))) !== parent) {
            printWarning(`parent changed for ${action.path}; original at ${backup}`)
            continue
          }
          if (action.current !== undefined) await symlink(await readlink(backup), action.link)
          else await link(backup, action.link)
          if (code === 0) printWarning(`restored ${action.path} — stow left no replacement`)
        }
        await unlink(backup)
      } catch {
        printWarning(`kept original ${action.path} at ${backup}`)
      }
    }
    await rmdir(dir).catch(() => printWarning(`reclaim directory retained: ${dir}`))
    if (reclaimed) printSuccess(`reclaimed ${reclaimed} path(s) with identical content`)
  }
}

async function applyStow(adopt: boolean): Promise<number> {
  const flags = ["-v", "-d", DOTFILES_DIR, "-t", HOME]
  if (adopt) flags.unshift("--adopt")

  // A distro overlay (home-cachyos, home-omarchy) need not exist in every checkout,
  // and stow fails on a package directory it cannot find.
  const present = await Promise.all(STOW_PACKAGES.map((p) => pathExists(join(DOTFILES_DIR, p))))
  const packages = STOW_PACKAGES.filter((_, i) => present[i])

  // The overlays must first unfold links left by the old home-only layout. A
  // single `stow -R home home-<platform>` unlinks the shared directory before
  // Stow inspects the overlay and aborts with "invalid target".
  for (const overlay of packages.filter((p) => p !== "home")) {
    const prepared = await runInteractiveCode(["stow", "-S", ...flags, overlay])
    if (prepared !== 0) return prepared
  }

  return await runInteractiveCode(["stow", "-R", ...flags, ...packages])
}

export async function stow(argv: string[] = []): Promise<number> {
  if (!(await commandExists("stow"))) {
    printError(
      `GNU Stow not installed (${IS_DARWIN ? "brew install stow" : "sudo pacman -S stow"})`,
    )
    return 1
  }

  const adopt = argv.includes("--adopt")
  const dryRun = argv.includes("--dry-run")

  if (adopt) {
    printWarning(
      "--adopt: existing files are moved INTO the repo (safe only if they match; review 'git diff' after)",
    )
  }

  const plan = await planStowAll()
  renderPlan(plan)

  if (dryRun) {
    printInfo("--dry-run: nothing was changed")
    return plan.conflicts.length === 0 ? 0 : 1
  }

  if (plan.conflicts.some((conflict) => !conflict.adoptable)) {
    printError("Resolve the conflicts above before stowing; --adopt only handles real files.")
    return 1
  }
  if (plan.conflicts.length > 0 && !adopt) {
    printError(`${plan.conflicts.length} conflict(s): real files already exist at those paths.`)
    printInfo(
      `First-time on an existing machine? Run: dotfiles stow --adopt  (adopts them; then check 'git -C ${DOTFILES_DIR} diff')`,
    )
    return 1
  }

  const code = await reclaimAndStow(plan, adopt)
  if (code === 0) printSuccess("Dotfiles stowed")
  else printError("stow failed")
  return code
}
