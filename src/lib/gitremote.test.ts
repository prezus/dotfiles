import { expect, it } from "bun:test"
import { chmod, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { env } from "./exec.ts"
import { classifyLsRemote, lsRemote } from "./gitremote.ts"

// Regression: a Pi plugin whose GitHub repo had been removed made
// `dotfiles pi update` ask for a GitHub login.
it("calls a remote that demands a login gone, without asking for one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gitremote-"))
  const asked = join(dir, "asked")
  const askpass = join(dir, "askpass")
  await writeFile(askpass, `#!/bin/sh\ntouch '${asked}'\necho x\n`)
  await chmod(askpass, 0o755)
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="GitHub"' } }),
  })
  const previous = env.get("GIT_ASKPASS")
  env.set("GIT_ASKPASS", askpass)
  try {
    const result = await lsRemote(["--tags", `http://127.0.0.1:${server.port}/owner/tool`])
    expect(classifyLsRemote(result)).toBe("gone")
    expect(await Bun.file(asked).exists()).toBe(false)
  } finally {
    env.set("GIT_ASKPASS", previous ?? "")
    await server.stop(true)
  }
})
