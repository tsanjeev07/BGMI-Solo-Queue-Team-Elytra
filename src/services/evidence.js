import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { requireThat as check } from '../storage/store.js';

export async function saveImage(ctx, attachment) {
  const limit = 10 * 1024 * 1024;
  check(
    attachment && attachment.size > 0 && attachment.size <= limit,
    'Attach a screenshot up to 10 MiB.',
  );
  const url = new URL(attachment.url);
  check(
    url.protocol === 'https:' &&
      ['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname),
    'Invalid attachment source.',
  );
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(25000) });
  check(res.ok, 'Screenshot download failed. Upload it again.');
  const parts = [];
  let size = 0;
  for await (const part of res.body) {
    size += part.length;
    check(size <= limit, 'Screenshot too large.');
    parts.push(part);
  }
  const data = Buffer.concat(parts);
  const ext = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? 'png'
    : data[0] === 255 && data[1] === 216 && data[2] === 255
      ? 'jpg'
      : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
        ? 'webp'
        : null;
  check(ext, 'Upload a PNG, JPEG or WebP screenshot.');
  const folder = path.join(ctx.data, 'evidence');
  mkdirSync(folder, { recursive: true });
  const name = randomUUID() + '.' + ext,
    target = path.join(folder, name);
  try {
    await writeFile(target + '.part', data, { flag: 'wx' });
    await rename(target + '.part', target);
  } finally {
    await rm(target + '.part', { force: true });
  }
  return name;
}
export const evidencePath = (ctx, name) => path.join(ctx.data, 'evidence', path.basename(name));
