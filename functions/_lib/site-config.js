/**
 * Runtime site configuration parsed from Cloudflare Workers / Pages environment variables.
 * Zero Node.js dependencies — shared across `functions/api/*`, `worker.js`, and `scripts/dev-server.mjs`.
 */

import { normalizeBlogUrl } from './blog-analyzer-core.js';

const MAX_EXAMPLE_BLOGS = 12;
const MAX_LABEL_LEN = 24;

export function toShareBlogParam(normalizedUrl) {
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

/**
 * Parse optional `BLOCKED_BLOGS` env var (comma / semicolon / newline separated domains or URLs)
 * used to instantly hide unwanted blogs from the homepage showcase without touching code.
 */
export function parseBlockedBlogs(rawValue) {
  const blocked = new Set();
  const text = String(rawValue || '').trim();
  if (!text) return blocked;
  for (const token of text.split(/[,，;；\r\n]+/)) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    try {
      const normalized = normalizeBlogUrl(trimmed);
      const parsed = new URL(normalized);
      blocked.add(parsed.host.toLowerCase());
      blocked.add(parsed.hostname.toLowerCase());
      blocked.add(toShareBlogParam(normalized).toLowerCase());
    } catch {
      blocked.add(trimmed.toLowerCase());
    }
  }
  return blocked;
}

export function isBlockedBlog(blogOrUrl, blockedSet) {
  if (!blockedSet || blockedSet.size === 0 || !blogOrUrl) return false;
  const raw = String(blogOrUrl).trim();
  if (!raw) return false;
  if (blockedSet.has(raw.toLowerCase())) return true;
  try {
    const normalized = normalizeBlogUrl(raw);
    const parsed = new URL(normalized);
    return (
      blockedSet.has(parsed.host.toLowerCase()) ||
      blockedSet.has(parsed.hostname.toLowerCase()) ||
      blockedSet.has(toShareBlogParam(normalized).toLowerCase())
    );
  } catch {
    return false;
  }
}

export function buildPublicConfig(env = {}) {
  const blocked = parseBlockedBlogs(env?.BLOCKED_BLOGS);
  const examples = parseExampleBlogs(env?.EXAMPLE_BLOGS).filter((it) => !isBlockedBlog(it.blog, blocked));
  return {
    examples,
  };
}
