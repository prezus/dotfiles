import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markersFor } from "./managed-block.ts"

const ghostty = markersFor("ghostty")

// HOME is captured at import; run the actual writers in isolated processes.
for (const { path, config, command } of [
  {
    path: ".ssh/config",
    config: "# >>> dotfiles managed ssh >>>\nHost *\nHost keep\n    User me\n",
    command: 'import { ssh } from "./ssh.ts"; process.exit(await ssh())',
  },
  {
    path: ".config/ghostty/config",
    config: `${ghostty.begin}\nfont-size = 14\n${ghostty.begin}\nold\n${ghostty.end}\n${ghostty.end}\n`,
    command: 'import { omarchyIncludes } from "./omarchy.ts"; process.exit(await omarchyIncludes(true))',
  },
]) {
  test(`malformed markers leave ${path} untouched`, async () => {
    const home = await mkdtemp(join(tmpdir(), "dotfiles-markers-"))
    try {
      const file = join(home, path)
      await Bun.write(file, config)
      const child = Bun.spawnSync([process.execPath, "-e", command], {
        cwd: join(import.meta.dir, "../commands"),
        env: { HOME: home },
      })
      expect(child.exitCode).toBe(1)
      expect(child.stderr.toString()).toContain(file)
      expect(await Bun.file(file).text()).toBe(config)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
}
