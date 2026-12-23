'use strict';

const { get, jar, sleep } = require('./http');
const {
  extractFileId,
  parseStage1,
  parseStage1Box,
  parseStage2,
  parseBoxMeta,
} = require('./parser');

const DRIVE_HOSTS = [
  'hubcloud.mov',
  'hubcloud.cx',
  'hubcloud.in',
  'hubcloud.pw',
  'hubcloud.fans',
  'hubcloud.club',
  'hubcloud.foo',
];

/**
 * /drive/{id} and /video/{id} flow:
 * page → gamerxyt token → final servers
 * pathSeg: 'drive' | 'video'
 */
async function bypassDrive(id, pathSeg = 'drive', preferredHost = null) {
  const hosts = preferredHost
    ? [preferredHost, ...DRIVE_HOSTS.filter(h => h !== preferredHost)]
    : DRIVE_HOSTS;

  // try requested path first, then the other gamerxyt path as fallback
  const pathOrder = pathSeg === 'video'
    ? ['video', 'drive']
    : ['drive', 'video'];

  let stage1Html = null;
  let stage1Url  = null;
  let usedPath   = pathSeg;

  outer:
  for (const path of pathOrder) {
    for (const host of hosts) {
      const url = `https://${host}/${path}/${id}`;
      try {
        const res = await get(url, { referer: 'https://www.google.com/' });
        if (res.status === 200 && res.body.length > 500 && /gamerxyt\.com/i.test(res.body)) {
          stage1Html = res.body;
          stage1Url  = res.finalUrl;
          usedPath   = path;
          console.log(`[bypass] Stage1 OK from ${host}/${path}`);
          break outer;
        }
      } catch (e) {
        console.warn(`[bypass] Host ${host}/${path} failed: ${e.message}`);
      }
    }
  }

  if (!stage1Html) throw new Error(`File not found (id: ${id}, path: ${pathSeg})`);

  const { tokenUrl, meta } = parseStage1(stage1Html);
  console.log(`[bypass] Token URL: ${tokenUrl}`);

  jar.set('xla', 's4t');
  jar.set('xyt', '1');

  // gamerxyt has a ~2s timer; without this it bounces to ads
  await sleep(2500);

  let finalHtml, finalUrl;
  try {
    const res = await get(tokenUrl, { referer: stage1Url });
    finalHtml = res.body;
    finalUrl  = res.finalUrl;
    console.log(`[bypass] Final URL: ${finalUrl}`);
  } catch (e) {
    throw new Error(
      `gamerxyt rejected the request: ${e.message}. Use a fresh URL from HDHub4u.ms`
    );
  }

  const servers = parseStage2(finalHtml);
  if (servers.length === 0) {
    console.error('[bypass] Final URL:', finalUrl);
    console.error('[bypass] HTML snippet:', finalHtml.slice(0, 3000));
    throw new Error('No download links found. Token expired — get a fresh URL from HDHub4u.ms');
  }

  console.log(`[bypass] Found ${servers.length} servers`);

  return {
    success     : true,
    file_id     : id,
    kind        : usedPath,
    metadata    : meta,
    servers,
    token_url   : tokenUrl,
    final_page  : finalUrl,
    extracted_at: new Date().toISOString(),
  };
}

/**
 * /box/{id} flow: box page → same-host ?t= token → final servers
 * No gamerxyt. Token link is id="download" on the first page.
 */
async function bypassBox(id, preferredHost) {
  const hosts = preferredHost
    ? [preferredHost, ...DRIVE_HOSTS.filter(h => h !== preferredHost)]
    : DRIVE_HOSTS;

  let stage1Html = null;
  let stage1Url  = null;

  for (const host of hosts) {
    const url = `https://${host}/box/${id}`;
    try {
      const res = await get(url, { referer: 'https://www.google.com/' });
      if (res.status === 200 && res.body.length > 500) {
        // must look like a real box page (has download or ?t=)
        if (/id=["']download["']|\/box\/[a-zA-Z0-9_-]+\?t=/i.test(res.body) || res.body.includes('Generate Direct')) {
          stage1Html = res.body;
          stage1Url  = res.finalUrl;
          console.log(`[bypass] Box Stage1 OK from ${host}`);
          break;
        }
      }
    } catch (e) {
      console.warn(`[bypass] Box host ${host} failed: ${e.message}`);
    }
  }

  if (!stage1Html) throw new Error(`Box file not found (id: ${id})`);

  const { tokenUrl, meta } = parseStage1Box(stage1Html, stage1Url);
  console.log(`[bypass] Box token URL: ${tokenUrl}`);

  jar.set('xla', 's4t');
  jar.set('xyt', '1');

  // page JS hides loading for 2s before showing the button — mirror that
  await sleep(2200);

  let finalHtml, finalUrl;
  try {
    const res = await get(tokenUrl, { referer: stage1Url });
    finalHtml = res.body;
    finalUrl  = res.finalUrl;
    console.log(`[bypass] Box final URL: ${finalUrl}`);
  } catch (e) {
    throw new Error(`Box token page failed: ${e.message}. Refresh the box URL and retry.`);
  }

  const servers = parseStage2(finalHtml);
  if (servers.length === 0) {
    console.error('[bypass] Box final URL:', finalUrl);
    console.error('[bypass] HTML snippet:', finalHtml.slice(0, 3000));
    throw new Error('No download links on box final page. Token may have expired — refresh /box/ URL.');
  }

  const fullMeta = parseBoxMeta(finalHtml, meta);
  console.log(`[bypass] Box found ${servers.length} servers`);

  return {
    success     : true,
    file_id     : id,
    kind        : 'box',
    metadata    : fullMeta,
    servers,
    token_url   : tokenUrl,
    final_page  : finalUrl,
    extracted_at: new Date().toISOString(),
  };
}

async function bypass(inputUrl) {
  const { id, host, kind } = extractFileId(inputUrl);

  if (kind === 'box') {
    return bypassBox(id, host);
  }
  return bypassDrive(id);
}

module.exports = { bypass, bypassDrive, bypassBox };
