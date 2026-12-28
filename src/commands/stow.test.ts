import { afterEach, describe, expect, it } from "bun:test"
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IS_DARWIN } from "../lib/platform.ts"

const roots: string[] = []
const overlay = IS_DARWIN ? "home-darwin" : "home-linux"
const platform = IS_DARWIN ? "darwin" : "linux"

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "dotfiles-stow-command-"))
  roots.push(root)
  const repo = join(root, "repo")
  const source = join(repo, "home")
  const target = join(root, "target")
  await mkdir(source, { recursive: true })
  await mkdir(target)

  function run(...args: string[]) {
    const child = Bun.spawnSync([process.execPath, join(import.meta.dir, "../cli.ts"), "stow", ...args], {
      env: { DOTFILES_DIR: repo, HOME: target, PATH: `${root}:${process.env.PATH}` },
    })
    return { code: child.exitCode, output: child.stdout.toString() + child.stderr.toString() }
  }
  return { root, repo, source, target, run }
}

describe("stow command", () => {
  it("refuses a mixed plan before reclaim, even with --adopt for a directory conflict", async () => {
    const { root, source, target, run } = await fixture()
    await writeFile(join(root, "stow"), "#!/bin/sh\nexit 42\n", { mode: 0o755 })
    await writeFile(join(source, "same"), "same")
    await writeFile(join(target, "same"), "same")
    await writeFile(join(source, "different"), "repo")
    await writeFile(join(target, "different"), "user")
    expect(run().code).toBe(1)
    expect(await readFile(join(target, "same"), "utf8")).toBe("same")

    await mkdir(join(source, "blocked"))
    await writeFile(join(target, "blocked"), "file")
    expect(run("--adopt").code).toBe(1)
    expect(await readFile(join(target, "same"), "utf8")).toBe("same")
  })

  it("previews without reclaiming and still lets GNU Stow adopt differing files", async () => {
    const { source, target, run } = await fixture()
    await writeFile(join(source, "same"), "same")
    await writeFile(join(target, "same"), "same")
    await writeFile(join(source, "different"), "repo")
    await writeFile(join(target, "different"), "user")
    expect(run("--adopt", "--dry-run").code).toBe(1)
    expect((await lstat(join(target, "same"))).isFile()).toBe(true)
    expect(await readFile(join(source, "different"), "utf8")).toBe("repo")

    expect(run("--adopt").code).toBe(0)
    expect(await readFile(join(source, "different"), "utf8")).toBe("user")
    expect((await lstat(join(target, "same"))).isSymbolicLink()).toBe(true)
    expect((await readdir(target)).filter((name) => name.startsWith(".dotfiles-reclaim-"))).toEqual([])
  })

  it("restores files and links ignored by GNU Stow", async () => {
    const { root, source, target, run } = await fixture()
    for (const name of [".gitignore", "backup~", "normal"]) await writeFile(join(source, name), "same")
    await writeFile(join(target, ".gitignore"), "same")
    await writeFile(join(root, "provider"), "same")
    await symlink("../provider", join(target, "backup~"))
    await writeFile(join(target, "normal"), "same")

    expect(run().code).toBe(0)
    expect(await readFile(join(target, ".gitignore"), "utf8")).toBe("same")
    expect(await readlink(join(target, "backup~"))).toBe("../provider")
    expect((await lstat(join(target, "normal"))).isSymbolicLink()).toBe(true)
  })

  it("reclaims and adopts regular files opposite relative symlinks in the package", async () => {
    const { source, target, run } = await fixture()
    await writeFile(join(source, "original"), "same")
    await symlink("original", join(source, "same"))
    await symlink("original", join(source, "different"))
    await writeFile(join(target, "same"), "same")
    await writeFile(join(target, "different"), "user")

    expect(run("--adopt").code).toBe(0)
    expect(await readlink(join(source, "same"))).toBe("original")
    expect((await lstat(join(target, "same"))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(source, "different"), "utf8")).toBe("user")
  })

  it("restores reclaimed files and links after stow fails without replacing new entries", async () => {
    const { root, source, target, run } = await fixture()
    for (const name of ["file", "link", "taken"]) await writeFile(join(source, name), "same")
    await writeFile(join(target, "file"), "same", { mode: 0o600 })
    await writeFile(join(target, "taken"), "same")
    await writeFile(join(root, "provider"), "same")
    await symlink("../provider", join(target, "link"))
    await writeFile(join(root, "stow"), `#!/bin/sh
for name in file link taken; do
  if test -e "$HOME/$name" || test -L "$HOME/$name"; then exit 2; fi
done
ln -s missing "$HOME/taken"
exit 42
`, { mode: 0o755 })

    const { code, output } = run()
    expect(code).toBe(42)
    const backups = [...new Bun.Glob(".dotfiles-reclaim-*/*").scanSync({ cwd: target, absolute: true })]
    expect(backups).toHaveLength(1)
    for (const backup of backups) {
      expect(await readFile(backup, "utf8")).toBe("same")
      expect(output).toContain(backup)
    }
    expect(await readFile(join(target, "file"), "utf8")).toBe("same")
    expect((await lstat(join(target, "file"))).mode & 0o777).toBe(0o600)
    expect(await readlink(join(target, "link"))).toBe("../provider")
    expect(await readlink(join(target, "taken"))).toBe("missing")
  })

  it("migrates a folded home-only directory into the shared and platform layout", async () => {
    const { repo, target, run } = await fixture()
    await Promise.all([
      mkdir(join(repo, "home", ".config", "git"), { recursive: true }),
      mkdir(join(repo, overlay, ".config", "git"), { recursive: true }),
    ])
    await Promise.all([
      writeFile(join(repo, "home", ".config", "git", "ignore"), "shared\n"),
      writeFile(join(repo, overlay, ".config", "git", "platform"), `${platform}\n`),
    ])

    const oldLayout = Bun.spawnSync(["stow", "-S", "-d", repo, "-t", target, "home"], {
      env: { HOME: target, PATH: process.env.PATH },
    })
    expect(oldLayout.exitCode).toBe(0)

    const { code } = run()
    expect(code).toBe(0)
    expect(await readFile(join(target, ".config", "git", "ignore"), "utf8")).toBe("shared\n")
    expect(await readFile(join(target, ".config", "git", "platform"), "utf8")).toBe(`${platform}\n`)
  })
})
