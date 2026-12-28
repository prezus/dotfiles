import { describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { tapRemote } from "./brewtaps.ts"
import { classifyLsRemote, lsRemote } from "./gitremote.ts"

// The contract is git's stderr wording, so read it from a real git.
describe("tap remote probe", () => {
  it("tells a reachable remote from a missing one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "brewtaps-"))
    try {
      const live = join(dir, "live.git")
      await Bun.spawn(["git", "init", "--bare", "-q", live]).exited
      expect(classifyLsRemote(await lsRemote([live, "HEAD"]))).toBe("ok")
      expect(classifyLsRemote(await lsRemote([join(dir, "gone.git"), "HEAD"]))).toBe("gone")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("derives a declared tap's remote the way brew tap does", () => {
    expect(tapRemote("abue-ammar/tinycast", "trusted: true")).toBe("https://github.com/abue-ammar/homebrew-tinycast")
    expect(tapRemote("x/y", '"git@github.com:x/custom.git"')).toBe("git@github.com:x/custom.git")
  })

  it("does not call a network failure dead", () => {
    const stderr = "fatal: unable to access 'https://github.com/x/y/': Could not resolve host: github.com"
    expect(classifyLsRemote({ code: 128, stderr })).toBe("unknown")
  })

  it("reads GitHub's answer for a deleted repo as gone", () => {
    const stderr = "fatal: could not read Username for 'https://github.com': terminal prompts disabled"
    expect(classifyLsRemote({ code: 128, stderr })).toBe("gone")
  })
})
