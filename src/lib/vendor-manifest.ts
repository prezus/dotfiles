import { Schema } from "effect"

const Vendor = Schema.Struct({
  source: Schema.String,
  pinnedCommit: Schema.String,
  vendoredOn: Schema.String,
})

/** Parse the JSON representation written by the skills vendoring process. */
export const VendorManifestJson = Schema.fromJsonString(
  Schema.Struct({
    vendors: Schema.Array(Vendor),
  }),
)

/** Parse the manifest's text. Throws when it does not match. */
export const decodeVendorManifest = Schema.decodeSync(VendorManifestJson)
