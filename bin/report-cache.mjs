import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MAX_SEALED, REPORT_TTL, reportCache } from '../src/report-cache.mjs';

const NAME = /^[a-f0-9]{64}\.hitch$/;
const MAX_DISK = 128 * 1024 * 1024;
const privateToUser = info => process.getuid && info.uid === process.getuid() && !(info.mode & 0o077);
const safeFile = info => info.isFile() && info.nlink === 1 && privateToUser(info) && info.size <= MAX_SEALED;

// One fixed directory. Never follow a cache file link, accept an arbitrary
// output path or persist any decryption key. The CLI works without this store.
export function localReportCache(key) {
  const dir = join(homedir(), '.hitch-report-cache');
  mkdirSync(dir, { recursive:true, mode:0o700 });
  const folder = lstatSync(dir);
  if (!folder.isDirectory() || !privateToUser(folder)) throw Error('private_directory_required');
  const started = Date.now();
  let bytes = 0, count = 0;
  for (const name of readdirSync(dir)) {
    if (!NAME.test(name)) continue;
    const path = join(dir, name), item = lstatSync(path);
    if (!safeFile(item)) continue;
    if (item.mtimeMs <= started - REPORT_TTL) unlinkSync(path);
    else { bytes += item.size; count++; }
  }
  const derive = purpose => Buffer.from(hkdfSync('sha256', key, 'hitch-local-reports-v1', purpose, 32));
  const index = derive('index');
  return reportCache({
    started, secret:derive('encryption').toString('base64'),
    keyFor:scope => createHmac('sha256', index).update(JSON.stringify(scope)).digest('hex'),
    load(id) {
      let fd;
      try {
        fd = openSync(join(dir, id + '.hitch'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        if (!safeFile(fstatSync(fd))) return { available:false };
        return { available:true, value:readFileSync(fd,'utf8') };
      } catch (error) { return { available:error.code === 'ENOENT' }; }
      finally { if (fd !== undefined) closeSync(fd); }
    },
    save(id, data) {
      const path = join(dir, id + '.hitch'), old = lstatSync(path, { throwIfNoEntry:false });
      if (old && (!safeFile(old) || old.mtimeMs > started)) return false;
      const next = bytes + data.length - (old?.size ?? 0);
      if (next > MAX_DISK || (!old && count >= 2048)) return false;
      const temp = join(dir, randomUUID() + '.tmp');
      writeFileSync(temp, data, { flag:'wx', mode:0o600 });
      try { renameSync(temp, path); }
      catch (error) { unlinkSync(temp); throw error; }
      if (!old) count++;
      bytes = next;
      return true;
    }
  });
}
