import { afterEach, beforeEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

// The bash shim against a pretend compiler: `build` writes a script that prints what it was built from.
let root: string
let home: string
let bin: string

const COMPILER = `#!/bin/sh
[ "$1" = build ] || exit 0
echo build >> "$HOME/builds"
echo "compiler chatter"
[ ! -e "$HOME/broken" ] || { echo half > "$3"; exit 1; }
printf '#!/bin/sh\\necho "blood %s root=$DOTFILES_CLI_ROOT args=$*"\\n' "$(cat main.blood)" > "$3"
chmod +x "$3"
`

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "dotfiles-shim-")))
  home = join(root, "home")
  bin = join(root, "bin")
  await mkdir(join(root, "cli"), { recursive: true })
  await mkdir(bin)
  await mkdir(home)
  await copyFile(join(import.meta.dir, "../dotfiles"), join(root, "dotfiles"))
  await writeFile(join(root, "bun.lock"), "")
  await writeFile(join(root, "cli/package.blood"), 'Package {\n    toolchain: "9.9.9"\n}\n')
  await writeFile(join(root, "cli/main.blood"), "v1")
  await writeFile(join(root, "cli/toolchain.sha256"), "")
  await script("bun", '[ "$1" = install ] || echo "typescript $*"')
  await script("clang", "echo 21.0.0")
  await script("xcode-select", "echo /clt")
})

afterEach(() => rm(root, { recursive: true, force: true }))

async function script(name: string, body: string, dir = bin): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`)
  await chmod(join(dir, name), 0o755)
}

async function installCompiler(): Promise<void> {
  const dir = join(home, ".blood/toolchains/v9.9.9")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "blood"), COMPILER, { mode: 0o755 })
}

function run(...args: string[]) {
  // /bin/bash is the stock 3.2 on macOS
  const r = Bun.spawnSync(["/bin/bash", join(root, "dotfiles"), ...args], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    stdin: "ignore",
  })
  return { out: r.stdout.toString(), err: r.stderr.toString(), code: r.exitCode }
}

const builds = async () => (await readFile(join(home, "builds"), "utf8").catch(() => "")).split("\n").length - 1

test("builds once, passes the arguments on, and rebuilds only for a source change", async () => {
  await installCompiler()
  expect(run("stow", "--dry-run").out).toBe(`blood v1 root=${root} args=stow --dry-run\n`)
  await writeFile(join(root, "cli/main_tests.blood"), "a test is not part of the program")
  run()
  expect(await builds()).toBe(1)
  await writeFile(join(root, "cli/main.blood"), "v2")
  expect(run().out).toContain("blood v2")
  expect(await builds()).toBe(2)
  await writeFile(join(root, "cli/package.lock"), "new dependency")
  run()
  expect(await builds()).toBe(3)
  await mkdir(join(home, ".blood/toolchains/v9.9.10"), { recursive: true })
  await copyFile(join(home, ".blood/toolchains/v9.9.9/blood"), join(home, ".blood/toolchains/v9.9.10/blood"))
  await writeFile(join(root, "cli/package.blood"), 'Package {\n    toolchain: "9.9.10"\n}\n')
  expect(run().code).toBe(0)
  expect(await builds()).toBe(4)
})

test("a program that cannot start falls back, and one that fails does not", async () => {
  await installCompiler()
  run()
  const cache = join(home, ".cache/dotfiles-cli")
  const binary = join(cache, (await readdir(cache)).find((n) => n !== "latest")!)
  await writeFile(binary, "#!/no/such/interpreter\n", { mode: 0o755 })
  expect(run("doctor").out).toContain("typescript")
  await writeFile(binary, "#!/bin/sh\nexit 7\n", { mode: 0o755 })
  expect(run()).toMatchObject({ code: 7, out: "" })
})

test("a source change during the build is not stored under the old version", async () => {
  await installCompiler()
  const compiler = join(home, ".blood/toolchains/v9.9.9/blood")
  await writeFile(compiler, COMPILER.replace("echo build >>", "[ -e once ] || { : > once; echo v2 > main.blood; }; echo build >>"), { mode: 0o755 })
  expect(run().out).toContain("typescript")
  await writeFile(join(root, "cli/main.blood"), "v1")
  expect(run().out).toContain("blood v1")
})

test("an unusable cache directory falls back instead of failing", async () => {
  await installCompiler()
  await writeFile(join(home, ".cache"), "a file where the directory belongs")
  const r = run("doctor")
  expect(r.out).toContain("typescript")
  expect(r.code).toBe(0)
})

test("a tab press uses the previous binary instead of building", async () => {
  await installCompiler()
  run()
  await writeFile(join(root, "cli/main.blood"), "v2")
  expect(run("__commands").out).toContain("blood v1")
  // interrupted between storing the binary and pointing `latest` at it
  await rm(join(home, ".cache/dotfiles-cli/latest"))
  expect(run("__commands").out).toContain("blood v1")
  expect(await builds()).toBe(1)
})

test("a failed build falls back, leaves no half binary, and is not repeated", async () => {
  await installCompiler()
  await writeFile(join(home, "broken"), "")
  const first = run("doctor")
  expect(first.out).toBe(`typescript ${root}/src/cli.ts doctor\n`)
  expect(first.err).toContain("using the TypeScript CLI instead")
  expect(run("doctor").out).toContain("typescript")
  expect(await builds()).toBe(1)
  // what was wrong may have passed, so it is tried again after a while
  const cache = join(home, ".cache/dotfiles-cli")
  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- ages a file for the shim's `find -mmin`; nothing is timed
  const old = new Date(Date.now() - 11 * 60_000)
  for (const n of await readdir(cache)) if (n.endsWith(".failed")) await utimes(join(cache, n), old, old)
  run("doctor")
  expect(await builds()).toBe(2)
  await rm(join(home, "broken"))
  await writeFile(join(root, "cli/main.blood"), "v2")
  expect(run().out).toContain("blood v2")
})

test("installs the pinned compiler only when its SHA-256 matches", async () => {
  const pkg = join(root, "pkg")
  await mkdir(pkg)
  await writeFile(join(pkg, "blood"), COMPILER, { mode: 0o755 })
  const archive = join(root, "blood.tar.gz")
  expect(Bun.spawnSync(["tar", "-czf", archive, "-C", pkg, "blood"]).exitCode).toBe(0)
  await script("curl", `while [ "$1" != -o ]; do shift; done; cp "${archive}" "$2"`)
  const digest = createHash("sha256").update(await readFile(archive)).digest("hex")
  const list = (sum: string) =>
    ["macos-arm64", "linux-x86_64", "linux-arm64"].map((h) => `${sum}  blood-9.9.9-${h}.tar.gz\n`).join("")

  await writeFile(join(root, "cli/toolchain.sha256"), list("0".repeat(64)))
  const refused = run()
  expect(refused.err).toContain("does not match its SHA-256")
  expect(refused.out).toContain("typescript")

  await writeFile(join(root, "cli/toolchain.sha256"), list(digest))
  expect(run().out).toContain("blood v1")
})
