import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidencePath } from './evidence.js';

const packaged = fileURLToPath(new URL('../../assets/access-example/', import.meta.url));
export function accessExample(ctx) {
  const saved = ctx.s.meta('accessExample');
  if (saved && existsSync(evidencePath(ctx, saved.image)))
    return { ...saved, file: evidencePath(ctx, saved.image), name: saved.image };
  for (const [dir, filename] of [
    [ctx.data, 'bgmi-profile-example.webp'],
    [packaged, 'bgmi-profile-example.webp'],
    [ctx.data, 'bgmi-profile-example.jpg'],
  ]) {
    if (!existsSync(path.join(dir, filename))) continue;
    const file = path.join(dir, filename),
      config = path.join(dir, 'access-example.json');
    const stamp = statSync(file).mtimeMs,
      configStamp = existsSync(config) ? statSync(config).mtimeMs : 0;
    const key = [file, stamp, configStamp].join('/');
    if (ctx.exampleCache?.key !== key) {
      const profile = configStamp ? JSON.parse(readFileSync(config, 'utf8')) : {};
      ctx.exampleCache = {
        key,
        sample: { ...profile, file, name: 'example-' + Math.floor(stamp) + path.extname(file) },
      };
    }
    return ctx.exampleCache.sample;
  }
  return {};
}
