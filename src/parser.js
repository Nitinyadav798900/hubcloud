'use strict';

/**
 * Extract file ID + path kind from any HubCloud URL variant.
 * Supports: /drive/{id}, /d/{id}, /box/{id}, /video/{id}
 */
function extractFileId(inputUrl) {
  try {
    const u = new URL(inputUrl);
    const match = u.pathname.match(/\/(?:drive|d|box|video)\/([a-zA-Z0-9_-]+)/i);
    if (!match) {
      throw new Error('Could not extract file ID (expected /drive/, /d/, /box/, or /video/)');
    }
    const path = u.pathname.toLowerCase();
    let kind = 'drive';
    if (path.includes('/box/')) kind = 'box';
    else if (path.includes('/video/')) kind = 'video';
    return { id: match[1], host: u.hostname, kind };
  } catch (e) {
    throw new Error(`Invalid URL: ${e.message}`);
  }
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Stage-1 parse for /drive/ pages: gamerxyt token URL + metadata
 */
function parseStage1(html) {
  const meta = {};

  const hdrMatch = html.match(/<div[^>]*card-header[^>]*>\s*([^<\n]{3,200}?)\s*<\/div>/i);
  if (hdrMatch) meta.filename = hdrMatch[1].trim();

  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  if (!meta.filename && titleMatch) meta.filename = titleMatch[1].trim();

  const sizeMatch = html.match(/File Size[\s\S]{1,80}?<i[^>]*>([\d.\s]+[KMGT]B)<\/i>/i);
  if (sizeMatch) meta.size = sizeMatch[1].trim();

  const typeMatch = html.match(/File Type[\s\S]{1,80}?<i[^>]*>([^<]+)<\/i>/i);
  if (typeMatch) meta.type = typeMatch[1].trim();

  const dateMatch = html.match(/Share Date[\s\S]{1,80}?<i[^>]*>([^<]+)<\/i>/i);
  if (dateMatch) meta.date = dateMatch[1].trim();

  let tokenUrl = null;

  const anchorMatch = html.match(/href=["'](https:\/\/gamerxyt\.com[^"']+)["']/i);
  if (anchorMatch) tokenUrl = anchorMatch[1];

  if (!tokenUrl) {
    const jsVarMatch = html.match(/var\s+url\s*=\s*["'](https?:\/\/[^"']+)["']/);
    if (jsVarMatch) tokenUrl = jsVarMatch[1];
  }

  if (!tokenUrl) {
    const jsLocMatch = html.match(/window\.location(?:\.href)?\s*=\s*["'](https?:\/\/gamerxyt[^"']+)["']/);
    if (jsLocMatch) tokenUrl = jsLocMatch[1];
  }

  if (!tokenUrl) {
    const anyMatch = html.match(/(https:\/\/gamerxyt\.com\/[^\s"'<>]+)/i);
    if (anyMatch) tokenUrl = anyMatch[1];
  }

  if (!tokenUrl) throw new Error('Token URL not found in Stage-1 HTML');

  return { tokenUrl: decodeHtmlEntities(tokenUrl), meta };
}

/**
 * Stage-1 parse for /box/ pages.
 * Button is: <a id="download" href="https://hubcloud.mov/box/{id}?t={token}">
 * No gamerxyt — token stays on hubcloud host.
 */
function parseStage1Box(html, baseUrl) {
  const meta = {};

  const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
  if (titleMatch) meta.filename = titleMatch[1].trim();

  const hdrMatch = html.match(/<div[^>]*card-header[^>]*>\s*([^<\n]{3,200}?)\s*<\/div>/i);
  if (hdrMatch) meta.filename = hdrMatch[1].trim();

  let tokenUrl = null;

  // 1. #download href with ?t=
  const dlMatch = html.match(/id=["']download["'][^>]*href=["']([^"']+)["']/i)
    || html.match(/href=["']([^"']+)["'][^>]*id=["']download["']/i);
  if (dlMatch) tokenUrl = dlMatch[1];

  // 2. any /box/{id}?t=...
  if (!tokenUrl) {
    const boxTok = html.match(/href=["']((?:https?:\/\/[^"']+)?\/box\/[a-zA-Z0-9_-]+\?t=[a-zA-Z0-9]+)["']/i);
    if (boxTok) tokenUrl = boxTok[1];
  }

  // 3. absolute hubcloud box token
  if (!tokenUrl) {
    const abs = html.match(/(https:\/\/hubcloud\.[a-z]+\/box\/[a-zA-Z0-9_-]+\?t=[a-zA-Z0-9]+)/i);
    if (abs) tokenUrl = abs[1];
  }

  if (!tokenUrl) throw new Error('Box token URL not found (id="download" or ?t= missing)');

  // relative → absolute
  if (tokenUrl.startsWith('/')) {
    const base = new URL(baseUrl);
    tokenUrl = `${base.origin}${tokenUrl}`;
  } else if (!tokenUrl.startsWith('http')) {
    tokenUrl = new URL(tokenUrl, baseUrl).href;
  }

  return { tokenUrl: decodeHtmlEntities(tokenUrl), meta };
}

/**
 * Stage-2 parse: extract all download links from final page
 * (works for both gamerxyt final page and /box/?t= final page)
 */
function parseStage2(html) {
  const links = [];
  const seen  = new Set();

  function push(label, url, server) {
    if (!url) return;
    url = decodeHtmlEntities(url);
    if (!url.startsWith('http') || seen.has(url)) return;
    // skip self/box intermediate + hubcloud report
    if (/\/box\/[a-zA-Z0-9_-]+(\?t=|$)/i.test(url)) return;
    if (/hubcloud\.[a-z]+\/tg\/go/i.test(url) === false && /hubcloudreport|box\/admin|hubcloud\.fans/i.test(url)) return;
    seen.add(url);
    links.push({ label, url, server });
  }

  // FSLv2 (id="s3")
  const s3Match = html.match(/id=["']s3["'][^>]*href=["']([^"']+)["']|href=["']([^"']+)["'][^>]*id=["']s3["']/i);
  if (s3Match) push('FSLv2 Server', s3Match[1] || s3Match[2], 'fslv2');

  // FSL (id="fsl")
  const fslMatch = html.match(/id=["']fsl["'][^>]*href=["']([^"']+)["']|href=["']([^"']+)["'][^>]*id=["']fsl["']/i);
  if (fslMatch) push('FSL Server', fslMatch[1] || fslMatch[2], 'fsl');

  // R2 / S3 signed
  const r2Re = /href=["'](https:\/\/[a-z0-9]+\.r2\.cloudflarestorage\.com\/[^"']+)["']/gi;
  let m;
  while ((m = r2Re.exec(html)) !== null) {
    push('FSLv2 / Direct Server', m[1], 'r2');
  }

  // GPDL 10Gbps
  const gpdlRe = /href=["'](https:\/\/gpdl\.hubcloud[^"']+)["']/gi;
  while ((m = gpdlRe.exec(html)) !== null) {
    push('10Gbps Server', m[1], '10gbps');
  }

  // PixelDrain
  const pxlHrefRe = /href=["'](https:\/\/pixeldrain[^"']+)["']/gi;
  while ((m = pxlHrefRe.exec(html)) !== null) {
    push('PixelDrain Server', m[1], 'pixeldrain');
  }
  const pxlJs = html.match(/var\s+pxl\s*=\s*["'](https?:\/\/[^"']+)["']/);
  if (pxlJs) push('PixelDrain Server', pxlJs[1], 'pixeldrain');

  // FuckingFast / Buzz
  const ffRe = /href=["'](https:\/\/fuckingfast\.net\/[^"']+)["']/gi;
  while ((m = ffRe.exec(html)) !== null) {
    push('Buzz Server', m[1], 'buzz');
  }

  // Telegram
  const tgRe = /href=["'](https:\/\/hubcloud\.[a-z]+\/tg\/go[^"']+)["']/gi;
  while ((m = tgRe.exec(html)) !== null) {
    push('Telegram Download', m[1], 'telegram');
  }

  // Gofile
  const gfRe = /href=["'](https:\/\/gofile\.io\/[^"']+)["']/gi;
  while ((m = gfRe.exec(html)) !== null) {
    push('Gofile Server', m[1], 'gofile');
  }

  // transfer.it / MGT
  const mgtRe = /href=["'](https:\/\/transfer\.it\/[^"']+)["']/gi;
  while ((m = mgtRe.exec(html)) !== null) {
    push('MGT Server', m[1], 'mgt');
  }

  // HBPlay
  const hbRe = /href=["'](https:\/\/hbplay[^"']+)["']/gi;
  while ((m = hbRe.exec(html)) !== null) {
    push('Watch Online', m[1], 'stream');
  }

  // Label from single <a> button text: Download [X Server]
  // Keep match inside one tag pair so CSS/script hrefs never match
  const labeledRe = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>[\s\S]{0,400}?Download\s*\[([^\]]+)\]/gi;
  while ((m = labeledRe.exec(html)) !== null) {
    const url   = m[1];
    const label = m[2].trim();
    // skip non-download hosts
    if (/\.(css|js)(\?|$)/i.test(url) || /fontawesome|jsdelivr|cloudflareinsights|googleapis/i.test(url)) continue;
    const key = label.toLowerCase();
    let server = 'other';
    if (key.includes('fslv2') || key.includes('fsl')) server = 'fslv2';
    else if (key.includes('pixel')) server = 'pixeldrain';
    else if (key.includes('mgt') || key.includes('transfer')) server = 'mgt';
    else if (key.includes('gofile')) server = 'gofile';
    else if (key.includes('buzz') || key.includes('fucking')) server = 'buzz';
    else if (key.includes('10gb') || key.includes('gpdl')) server = '10gbps';
    else if (key.includes('telegram')) server = 'telegram';
    push(`Download [${label}]`, url, server);
  }

  // Generic btn-success / btn-danger fallback (skip assets)
  const btnRe = /class=["'][^"']*btn(?:-success|-danger|-primary)[^"']*["'][^>]*href=["']([^"']+)["']|href=["']([^"']+)["'][^>]*class=["'][^"']*btn(?:-success|-danger|-primary)[^"']*["']/gi;
  while ((m = btnRe.exec(html)) !== null) {
    const u = m[1] || m[2];
    if (!u || !u.startsWith('http')) continue;
    if (/\.(css|js)(\?|$)/i.test(u) || /fontawesome|jsdelivr|googleapis/i.test(u)) continue;
    push('Server', u, 'other');
  }

  return links;
}

/**
 * Pull metadata from final /box/?t= page if stage1 was thin
 */
function parseBoxMeta(html, meta = {}) {
  const out = { ...meta };
  const hdrMatch = html.match(/<div[^>]*card-header[^>]*>\s*([^<\n]{3,200}?)\s*<\/div>/i);
  if (hdrMatch) out.filename = hdrMatch[1].trim();

  const sizeMatch = html.match(/File Size[\s\S]{0,40}?<i[^>]*id=["']size["'][^>]*>([^<]+)<\/i>/i)
    || html.match(/id=["']size["'][^>]*>([^<]+)</i)
    || html.match(/File Size[\s\S]{1,80}?<i[^>]*>([\d.\s]+[KMGT]B)<\/i>/i);
  if (sizeMatch) out.size = sizeMatch[1].trim();

  return out;
}

module.exports = {
  extractFileId,
  parseStage1,
  parseStage1Box,
  parseStage2,
  parseBoxMeta,
  decodeHtmlEntities,
};
