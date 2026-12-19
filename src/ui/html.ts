/** Escapes text for HTML content and attributes. */
export const esc = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const UNESC: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }

/** Undoes `esc`. */
export const unesc = (html: string): string => html.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => UNESC[entity])
