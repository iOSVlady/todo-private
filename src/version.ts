// The version this build ships. This private copy has no update check and makes no internet request.

export type Version = { text: string; core: [number, number, number]; pre: (number | string)[] }

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/

/** A SemVer 2.0 version, `X.Y.Z[-pre][+build]`; `tag` also takes a leading `v`, as release tags have. */
export function parseVersion(value: unknown, tag = false): Version | null {
  if (typeof value !== 'string' || value.length > 128) return null
  const text = tag && /^v\d/.test(value) ? value.slice(1) : value
  const m = SEMVER.exec(text)
  if (!m) return null
  const core = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number]
  if (!core.every(Number.isSafeInteger)) return null
  const pre = m[4] ? m[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)) : []
  if (pre.some((id) => typeof id === 'number' && !Number.isSafeInteger(id))) return null
  return { text, core, pre }
}

/** `version` of an orca-plugin.json's text, or null. */
export function manifestVersion(text: string): string | null {
  try {
    const manifest: unknown = JSON.parse(text)
    return typeof manifest === 'object' && manifest !== null && 'version' in manifest ? (parseVersion(manifest.version)?.text ?? null) : null
  } catch {
    return null
  }
}
