import { expect, test } from "bun:test"
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

test("bootstrap retries incomplete installs and refreshes only when the lock changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "dotfiles-bootstrap-"))
  try {
    await copyFile(join(import.meta.dir, "../dotfiles"), join(root, "dotfiles"))
    const lock = join(root, "bun.lock")
    await writeFile(lock, "v1")
    await writeFile(join(root, "bun"), `#!/bin/sh
if [ "$1" != install ]; then echo commands; exit 0; fi
echo "installer output"
mkdir -p node_modules
case "$MODE" in
  fail) exit 1 ;;
  drift) echo changed >> bun.lock ;;
esac
`, { mode: 0o755 })

    function ranInstaller(mode: "ok" | "fail" | "drift" = "ok") {
      // /bin/bash is the stock 3.2 on macOS. Fish reads completions from stdout.
      const result = Bun.spawnSync(["/bin/bash", "./dotfiles", "__commands"], {
        cwd: root,
        env: { HOME: root, PATH: `${root}:/usr/bin:/bin`, MODE: mode },
      })
      expect(result.stdout.toString()).toBe(mode === "ok" ? "commands\n" : "")
      expect(result.exitCode).toBe(mode === "ok" ? 0 : 1)
      return result.stderr.toString().includes("installer output")
    }

    expect(ranInstaller("fail")).toBe(true)
    expect(ranInstaller()).toBe(true) // retry despite the leftover node_modules
    expect(ranInstaller()).toBe(false)
    await writeFile(lock, "v2")
    expect(ranInstaller("drift")).toBe(true)
    expect(ranInstaller()).toBe(true) // the changed lock was not stamped as installed
    expect(ranInstaller()).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
