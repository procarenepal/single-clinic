/**
 * Escapes text before it's interpolated into an HTML string that will be
 * fed to `document.write` (via printHtmlViaIframe) or otherwise injected as
 * markup. Any free-text clinical field (notes, diagnosis, history, a
 * medicine name) can contain `<`/`&`/etc. — without this, that text runs as
 * live HTML/script in the app's own origin the moment the document prints.
 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return "";

  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
