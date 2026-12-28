import { afterEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

type Manifests = Record<string, string>

/**
 * Runs the real fix in a child process, because the backend and DOTFILES_DIR are
 * fixed at import. The repo is a throwaway one, the package managers are stubs,
 * and the child starts OUTSIDE the repo, as `dotfiles doctor` usually does.
 */
async function runFix(opts: {
  platform: "darwin" | "linux"
  commits: Manifests[]
  workingTree?: Manifests
  stubs: Record<string, string>
}) {
  const root = await mkdtemp(join(tmpdir(), "dotfiles-fixes-"))
  directories.push(root)
  const repo = join(root, "repo")
  await mkdir(repo)

  // Built from scratch: an inherited GIT_DIR or GIT_INDEX_FILE (set inside git
  // hooks) would point `git add` and `git commit` below at the real repo.
  const env = {
    PATH: `${root}:/usr/bin:/bin`,
    HOME: root,
    DOTFILES_DIR: repo,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  }
  function spawn(cmd: string[], cwd = repo) {
    const child = Bun.spawnSync(cmd, { cwd, env })
    if (!child.success) throw new Error(`${cmd.join(" ")}: ${child.stderr}`)
    return child.stdout.toString()
  }
  const write = async (files: Manifests): Promise<void> => {
    for (const [name, text] of Object.entries(files)) await Bun.write(join(repo, "packages", name), text)
  }

  for (const [name, body] of Object.entries(opts.stubs)) {
    await writeFile(join(root, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  }
  spawn(["git", "init", "-q"])
  for (const files of opts.commits) {
    await write(files)
    spawn(["git", "add", "-A"])
    spawn(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x"])
  }
  await write(opts.workingTree ?? {})

  const script = `
    Object.defineProperty(process, "platform", { value: ${JSON.stringify(opts.platform)} })
    const { fixFor } = await import(${JSON.stringify(join(import.meta.dir, "fixes.ts"))})
    console.log(await fixFor("untracked-packages").run())
  `
  const message = spawn([process.execPath, "-e", script], root)
  return { message, manifest: (name: string) => Bun.file(join(repo, "packages", name)) }
}

const brewDump = (lines: string): string => `for arg; do case "$arg" in --file=*) cat > "\${arg#--file=}" <<'EOF'
${lines}
EOF
;; esac; done`

const pacmanQuery = (native: string, foreign: string): string =>
  `case "$1" in -Qqen) printf '${native}' ;; -Qqem) printf '${foreign}' ;; esac`

describe("untracked-packages fix", () => {
  it("on macOS, appends new installs but not committed or pending removals", async () => {
    const { manifest } = await runFix({
      platform: "darwin",
      commits: [
        { bundle: 'brew "kept"\ntap "me/committed", trusted: true\nbrew "pending"\n' },
        { bundle: 'brew "kept"\nbrew "pending"\n' },
      ],
      workingTree: { bundle: 'brew "kept"\n' },
      stubs: { brew: brewDump('brew "kept"\ntap "me/committed"\nbrew "pending"\nbrew "fresh"') },
    })

    expect(await manifest("bundle").text()).toBe('brew "kept"\nbrew "fresh"\n')
  })

  it("on Linux, appends to the pacman and AUR manifests and leaves the Brewfile alone", async () => {
    const { manifest } = await runFix({
      platform: "linux",
      commits: [
        { "arch.txt": "# tools\nkept\ngone-native\n", "aur.txt": "gone-aur\n", bundle: 'brew "kept"\n' },
        { "arch.txt": "# tools\nkept\n", "aur.txt": "" },
      ],
      stubs: { pacman: pacmanQuery("kept\\ngone-native\\nnew-native\\n", "gone-aur\\nnew-aur\\n") },
    })

    expect(await manifest("arch.txt").text()).toBe("# tools\nkept\nnew-native\n")
    expect(await manifest("aur.txt").text()).toBe("new-aur\n")
    expect(await manifest("bundle").text()).toBe('brew "kept"\n')
  })

  it("says so when the installed packages cannot be read", async () => {
    const { message, manifest } = await runFix({
      platform: "darwin",
      commits: [{ bundle: 'brew "kept"\n' }],
      stubs: { brew: "exit 1" },
    })

    expect(message).toContain("could not read Homebrew state")
    expect(await manifest("bundle").text()).toBe('brew "kept"\n')
  })
})
