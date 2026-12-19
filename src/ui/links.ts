// Describes a linked URL for its chip, from the URL alone (no network).
import { esc } from './html'

export type LinkKind = 'repo' | 'issue' | 'pr' | 'commit' | 'file' | 'link'

/** `label` is full (`acme/web#42`); `short` fits a row (`web#42`). */
export type LinkInfo = { kind: LinkKind; label: string; short: string }

const ICON: Record<LinkKind, string> = {
  repo: '<path d="M3.5 13V3.5A1.5 1.5 0 0 1 5 2h7.5v9.5H5A1.5 1.5 0 0 0 3.5 13zm0 0A1.5 1.5 0 0 0 5 14.5h7.5v-3"/>',
  issue: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1" fill="currentColor"/>',
  pr: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6"/>',
  commit: '<circle cx="8" cy="8" r="2.5"/><path d="M1.5 8h4M10.5 8h4"/>',
  file: '<path d="M4 1.5h5.5L12.5 4.5V14a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V2A.5.5 0 0 1 4 1.5zM9.5 1.5v3h3"/>',
  link: '<path d="M6.8 9.2 9.2 6.8M7.2 4.6l1-1a2.6 2.6 0 0 1 3.7 3.7l-1 1M8.8 11.4l-1 1a2.6 2.6 0 0 1-3.7-3.7l1-1"/>'
}

export const linkIcon = (kind: LinkKind): string => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICON[kind]}</svg>`

const KIND_NAME: Record<LinkKind, string> = {
  repo: 'Repository',
  issue: 'Issue',
  pr: 'Pull request',
  commit: 'Commit',
  file: 'File',
  link: 'Link'
}

function github(parts: string[]): LinkInfo | null {
  const [owner, repo, kind, id, ...rest] = parts
  if (!owner || !repo) return null
  const name = `${owner}/${repo}`
  if (!kind) return { kind: 'repo', label: name, short: repo }
  if (kind === 'issues' && id && /^\d+$/.test(id)) return { kind: 'issue', label: `${name}#${id}`, short: `${repo}#${id}` }
  if (kind === 'pull' && id && /^\d+$/.test(id)) return { kind: 'pr', label: `${name}#${id}`, short: `${repo}#${id}` }
  if (kind === 'commit' && id) return { kind: 'commit', label: `${name}@${id.slice(0, 7)}`, short: id.slice(0, 7) }
  if ((kind === 'blob' || kind === 'tree') && id) {
    const path = rest.join('/')
    return path
      ? { kind: 'file', label: `${name}/${path}`, short: rest[rest.length - 1] }
      : { kind: 'repo', label: `${name}@${id}`, short: `${repo}@${id}` }
  }
  return { kind: 'repo', label: `${name} · ${kind}`, short: repo }
}

function gitlab(parts: string[]): LinkInfo | null {
  const dash = parts.indexOf('-')
  const project = (dash === -1 ? parts : parts.slice(0, dash)).join('/')
  const repo = (dash === -1 ? parts : parts.slice(0, dash)).at(-1)
  if (!project || !repo) return null
  if (dash === -1) return { kind: 'repo', label: project, short: repo }
  const [kind, id] = parts.slice(dash + 1)
  if (kind === 'issues' && id) return { kind: 'issue', label: `${project}#${id}`, short: `${repo}#${id}` }
  if (kind === 'merge_requests' && id) return { kind: 'pr', label: `${project}!${id}`, short: `${repo}!${id}` }
  if (kind === 'commit' && id) return { kind: 'commit', label: `${project}@${id.slice(0, 7)}`, short: id.slice(0, 7) }
  return { kind: 'repo', label: project, short: repo }
}

/** Unknown sites read as host and path. */
export function describeLink(href: string): LinkInfo {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return { kind: 'link', label: href, short: href.slice(0, 24) }
  }
  const host = url.hostname.replace(/^www\./, '')
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const known =
    host === 'github.com'
      ? github(parts)
      : host === 'gitlab.com'
        ? gitlab(parts)
        : host === 'linear.app' && parts[1] === 'issue' && parts[2]
          ? { kind: 'issue' as const, label: parts[2], short: parts[2] }
          : null
  if (known) return known
  const path = url.pathname.replace(/\/$/, '')
  const label = `${host}${path.length > 32 ? `${path.slice(0, 31)}…` : path}`
  return { kind: 'link', label, short: host }
}

/** A chip that opens `href` in the browser. */
export function linkChip(href: string, size: 'short' | 'full'): string {
  const info = describeLink(href)
  return `<button class="link-chip" type="button" data-action="link" data-href="${esc(href)}" title="${esc(`${KIND_NAME[info.kind]}: ${href}`)}">${linkIcon(info.kind)}<span>${esc(size === 'short' ? info.short : info.label)}</span></button>`
}
