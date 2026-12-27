/**
 * Host-injected highlight.js rendering for fenced code blocks.
 * Mirrors Vditor's hljs contract: known languages are highlighted; empty,
 * unknown or unsupported languages fall back to escaped plain text.
 */

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

export function escapeCodeHTML(source){
  return String(source == null ? '' : source).replace(/[&<>]/g, (ch) => HTML_ESCAPES[ch]);
}

/** Normalize a fence language and resolve it against the injected hljs instance. */
export function resolveCodeLanguage(lang, hljs){
  const raw = String(lang == null ? '' : lang).trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'text' || raw === 'txt' || raw === 'plaintext') return 'plaintext';
  if (!hljs || typeof hljs.highlight !== 'function') return raw;
  if (typeof hljs.getLanguage === 'function'){
    try { return hljs.getLanguage(raw) ? raw : 'plaintext'; } catch (e){ return 'plaintext'; }
  }
  return raw;
}

/** Return highlight.js token HTML, or escaped plain text when unavailable. */
export function highlightCodeHTML(source, lang, hljs){
  const text = String(source == null ? '' : source);
  const language = resolveCodeLanguage(lang, hljs);
  if (!hljs || typeof hljs.highlight !== 'function' || !language || language === 'plaintext'){
    return escapeCodeHTML(text);
  }
  try {
    const result = hljs.highlight(text, { language, ignoreIllegals: true });
    return result && typeof result.value === 'string' ? result.value : escapeCodeHTML(text);
  } catch (e){
    return escapeCodeHTML(text);
  }
}