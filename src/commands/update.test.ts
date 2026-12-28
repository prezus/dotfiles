import { describe, expect, it } from "bun:test"
import { updateExtras, upgradeHomebrew, type UpdateRuntime } from "./update.ts"

describe("language-tool updates", () => {
  it("reports a failed updater after still attempting the remaining tools", async () => {
    const attempted: string[] = []
    const runtime: UpdateRuntime = {
      commandExists: async (bin) => bin === "rustup" || bin === "bun",
      runInteractiveCode: async (command) => {
        attempted.push(command[0] ?? "")
        return command[0] === "rustup" ? 1 : 0
      },
      probe: async () => ({ code: 127, stdout: "", stderr: "", ok: false }),
      readBundle: async () => [],
      readPwshManifest: async () => [],
    }

    const outcome = await updateExtras(runtime)

    expect(attempted).toEqual(["rustup", "bun"])
    expect(outcome).toEqual({ ok: false, detail: "failed: rustup" })
  })
})

it("lets brew upgrade prompt for sudo on the real terminal", async () => {
  let canPrompt = false
  await upgradeHomebrew({
    runInteractiveCode: async ([tool, action], opts) => {
      if (tool === "brew" && action === "upgrade") canPrompt = opts?.needsStdin === true
      return 0
    },
  })
  expect(canPrompt).toBe(true)
})
