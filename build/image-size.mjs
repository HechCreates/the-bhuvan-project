/* The intrinsic size of an image file, read from its header.
 *
 * WHY NOT sharp. sharp is a devDependency and the deploy installs with
 * `npm ci --omit=dev`, so it does not exist on the runner. The build needs
 * these numbers on every run, not only on the machine that happens to have
 * the image tools installed.
 *
 * WHY NOT A GENERATED MANIFEST. A committed JSON of dimensions is a second
 * copy of a fact the files already state, and this repository has been bitten
 * three times by a second copy quietly falling out of step with the first.
 * Reading the header costs about a millisecond per file and cannot go stale.
 *
 * Only the three formats the site actually ships: webp, png, jpeg. Anything
 * else returns null and the caller leaves the tag alone.
 */

import fs from 'fs';

/* 30 bytes covers png and webp; a jpeg has to be walked segment by segment,
   so it is read whole -- there is one jpeg on the site. */
const HEAD = 32;

export function imageSize(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const head = Buffer.alloc(HEAD);
    const n = fs.readSync(fd, head, 0, HEAD, 0);
    if (n < 16) return null;

    if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      /* PNG: IHDR is always the first chunk, width and height big-endian */
      return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
    }
    if (head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') {
      return webp(fd, head);
    }
    if (head[0] === 0xff && head[1] === 0xd8) {
      return jpeg(fs.readFileSync(file));
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/* WebP comes in three shapes and they store the size differently. All three
   are on this site: lossy photographs, lossless logos, and extended files
   with an alpha channel. */
function webp(fd, head) {
  const kind = head.toString('ascii', 12, 16);

  if (kind === 'VP8X') {
    /* canvas size, 24-bit little-endian, stored as size-1 */
    const b = Buffer.alloc(10);
    fs.readSync(fd, b, 0, 10, 24);
    return { width: (b[0] | (b[1] << 8) | (b[2] << 16)) + 1,
             height: (b[3] | (b[4] << 8) | (b[5] << 16)) + 1 };
  }
  if (kind === 'VP8 ') {
    /* lossy: 14 bytes in, after the 3-byte start code, 14 bits each */
    const b = Buffer.alloc(10);
    fs.readSync(fd, b, 0, 10, 23);
    return { width: b.readUInt16LE(3) & 0x3fff, height: b.readUInt16LE(5) & 0x3fff };
  }
  if (kind === 'VP8L') {
    /* lossless: 14 bits each, packed across four bytes after the signature */
    const b = Buffer.alloc(5);
    fs.readSync(fd, b, 0, 5, 21);
    const bits = b[1] | (b[2] << 8) | (b[3] << 16) | (b[4] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

/* JPEG: walk the segments to the start-of-frame, which is the only one that
   states the size. SOF0..SOF15 except the four that are not frames. */
function jpeg(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/* Run directly to check the reader against every image in the repository:
 *
 *     node build/image-size.mjs            every image, reports failures
 *     node build/image-size.mjs --sharp    also compares with sharp, locally
 */
if (process.argv[1] && process.argv[1].endsWith('image-size.mjs')) {
  const path = await import('path');
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(webp|png|jpe?g)$/i.test(e.name)) files.push(p.replace(/\\/g, '/'));
    }
  })('images');

  let bad = 0;
  const sizes = files.map(f => [f, imageSize(f)]);
  for (const [f, s] of sizes) {
    if (!s || !s.width || !s.height) { console.error('FAIL  no size: ' + f); bad++; }
  }
  console.log(`${files.length} images read, ${bad} unreadable`);

  if (process.argv.includes('--sharp')) {
    const { default: sharp } = await import('sharp');
    let off = 0;
    for (const [f, s] of sizes) {
      const m = await sharp(f).metadata();
      if (!s || m.width !== s.width || m.height !== s.height) {
        console.error(`FAIL  ${f}: header says ${s && s.width}x${s && s.height}, sharp says ${m.width}x${m.height}`);
        off++;
      }
    }
    console.log(off ? `${off} disagree with sharp` : 'every one agrees with sharp');
    bad += off;
  }
  process.exitCode = bad ? 1 : 0;
}
