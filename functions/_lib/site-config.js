/**
 * Runtime site configuration parsed from Cloudflare Workers / Pages environment variables.
 * Zero Node.js dependencies — shared across `functions/api/config.js`, `worker.js`, and `scripts/dev-server.mjs`.
 */

import { normalizeBlogUrl } from './blog-analyzer-core.js';

const MAX_EXAMPLE_BLOGS = 12;
const MAX_LABEL_LEN = 24;

function toShareBlogParam(normalizedUrl) {
  const parsed = new URL(normalizedUrl);
  const host = parsed.host.toLowerCase();
  if (parsed.protocol === 'https:' && !parsed.port && parsed.pathname === '/' && !parsed.search) {
    return host;
  }
  const pathPart = parsed.pathname === '/' && !parsed.search ? '' : parsed.pathname;
  return `${parsed.protocol.toLowerCase()}//${host}${pathPart}${parsed.search}`;
}

/**
 * Parse `EXAMPLE_BLOGS` env var into safe, normalized homepage example entries.
 * Supports comma / Chinese comma / semicolon / newline delimiters.
 * Each entry can be:
 *   - `liudon.com` or `https://liudon.com`
 *   - `流动|liudon.com` or `流动|https://liudon.com`
 */
export function parseExampleBlogs(rawValue) {
  const text = String(rawValue || '').trim();
  if (!text) return [];

  const tokens = text
    .split(/[,，;；\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const examples = [];
  const seen = new Set();

  for (const token of tokens) {
    let label = '';
    let rawBlog = token;
    const pipeIdx = token.indexOf('|');
    if (pipeIdx > 0) {
      label = token.slice(0, pipeIdx).trim().slice(0, MAX_LABEL_LEN);
      rawBlog = token.slice(pipeIdx + 1).trim();
    }
    if (!rawBlog) continue;

    let normalized;
    try {
      normalized = normalizeBlogUrl(rawBlog);
    } catch {
      continue;
    }

    const parsed = new URL(normalized);
    const host = parsed.host.toLowerCase();
    const blog = toShareBlogParam(normalized);
    const dedupKey = blog.toLowerCase();
    if (!blog || seen.has(dedupKey)) continue;

    seen.add(dedupKey);
    examples.push({
      blog,
      host,
      label: label && label.toLowerCase() !== host ? label : '',
    });
    if (examples.length >= MAX_EXAMPLE_BLOGS) break;
  }

  return examples;
}

export function buildPublicConfig(env = {}) {
  return {
    examples: parseExampleBlogs(env?.EXAMPLE_BLOGS),
  };
}
