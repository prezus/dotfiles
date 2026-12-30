import { describe, expect, it } from "bun:test"
import { Result, Schema } from "effect"
import { VendorManifestJson } from "./vendor-manifest.ts"

const decode = Schema.decodeUnknownResult(VendorManifestJson)

describe("VendorManifestJson", () => {
  it("accepts the consumed vendor record and rejects an incomplete one", () => {
    expect(
      Result.isSuccess(
        decode(JSON.stringify({ vendors: [{ source: "anthropic/skills", pinnedCommit: "abc123", vendoredOn: "2026-08-21" }] })),
      ),
    ).toBe(true)
    expect(Result.isFailure(decode(JSON.stringify({ vendors: [{ source: "anthropic/skills" }] })))).toBe(true)
  })
})
