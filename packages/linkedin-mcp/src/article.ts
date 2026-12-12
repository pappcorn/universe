// Article posts: a post whose content is a link card (URL, title, description,
// thumbnail), the way a shared link looks when someone pastes it in LinkedIn.
//
// LinkedIn's Posts API does not read the link for you: "The Posts API does not
// support URL scraping for article post creation [...] API partners must set
// article fields such as thumbnail, title, and description within the post."
// A URL in the commentary stays a bare link with no card. So the person gives
// the card's fields, and the thumbnail is uploaded through the Images API like
// any other image.
//
// Fields, checked against LinkedIn's ArticleContent schema (Marketing API,
// versions 202601-202611) on 2026-12-11:
//   source            URL      required
//   title             string   required, fewer than 400 characters
//   description       string   optional, fewer than 4,086 characters
//   thumbnail         ImageUrn optional (urn:li:image:… from the Images API)
//   thumbnailAltText  string   optional, fewer than 4,086 characters
//
// The thumbnail comes from a local file or from an https URL. Fetching a URL is
// the one request this connector makes to a host other than LinkedIn: it is a
// plain GET for the image the person named, carries no credential and no
// cookie, and happens only at preview time, so the bytes the person approved
// are the bytes that get uploaded.

import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { basename } from 'node:path';

import { charCount, inspectMedia, type LocalMedia } from './core';

/** "The length must be less than 400 characters." */
export const MAX_ARTICLE_TITLE_CHARS = 399;
/** "The length must be less than 4,086 characters." Description and alt text. */
export const MAX_ARTICLE_TEXT_CHARS = 4085;
/** A link card image is small. This caps the download, not LinkedIn's limit. */
export const MAX_THUMBNAIL_DOWNLOAD_BYTES = 10 * 1024 * 1024;
export const THUMBNAIL_FETCH_TIMEOUT_MS = 20_000;

/** LinkedIn Help's guidance for a link preview image: 1.91:1, 1200 x 627. */
export const RECOMMENDED_RATIO = 1.91;
/** LinkedIn Help: an image 200 pixels wide or narrower is not shown large; it
 *  appears as a small thumbnail at the left of the post. */
export const MIN_LARGE_WIDTH = 201;

export interface Thumbnail extends LocalMedia {
  data: Buffer;
  /** Where it came from, as the person gave it: a path or an https URL. */
  from: string;
  width?: number;
  height?: number;
}

export interface ArticleInput {
  url: string;
  title: string;
  description?: string;
  thumbnail?: string;
  thumbnailAltText?: string;
}

/** Validate what the person gave for the card. No I/O. */
export function checkArticle(a: ArticleInput): void {
  let u: URL;
  try {
    u = new URL(a.url);
  } catch {
    throw new Error(`article_url "${a.url}" is not an absolute URL.`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('article_url must be an http or https URL.');
  }
  if (!a.title.trim()) throw new Error('article_title cannot be blank.');
  const t = charCount(a.title);
  if (t > MAX_ARTICLE_TITLE_CHARS) {
    throw new Error(
      `article_title is ${t} characters; LinkedIn allows fewer than 400.`,
    );
  }
  for (const [name, v] of [
    ['article_description', a.description],
    ['article_thumbnail_alt_text', a.thumbnailAltText],
  ] as const) {
    if (v !== undefined && charCount(v) > MAX_ARTICLE_TEXT_CHARS) {
      throw new Error(
        `${name} is ${charCount(v)} characters; LinkedIn allows fewer than 4,086.`,
      );
    }
  }
  if (a.thumbnailAltText && !a.thumbnail) {
    throw new Error('article_thumbnail_alt_text needs article_thumbnail.');
  }
}

/** Whether the thumbnail is given as a URL rather than a local path. */
export function isRemote(thumbnail: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(thumbnail);
}

// ──────────────────────────────────────────────────────────────────────────────
// Image type and size, from the bytes
// ──────────────────────────────────────────────────────────────────────────────

/** The Images API takes JPG, PNG and GIF. Judged by content, not by a name or
 *  a Content-Type header, which can both be wrong. */
export function sniffImageType(
  data: Buffer,
): 'JPG' | 'PNG' | 'GIF' | undefined {
  if (data.length >= 8 && data.subarray(0, 8).equals(PNG_SIGNATURE))
    return 'PNG';
  if (
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  )
    return 'JPG';
  if (
    data.length >= 6 &&
    /^GIF8[79]a$/.test(data.subarray(0, 6).toString('latin1'))
  )
    return 'GIF';
  return undefined;
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Pixel size read from the image header, or undefined when it cannot be read.
 *  Used only to warn about the card's proportions; LinkedIn decides the rest. */
export function imageSize(
  data: Buffer,
): { width: number; height: number } | undefined {
  const type = sniffImageType(data);
  if (type === 'PNG' && data.length >= 24) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  }
  if (type === 'GIF' && data.length >= 10) {
    return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  }
  if (type === 'JPG') {
    let i = 2;
    while (i + 9 < data.length) {
      if (data[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = data[i + 1];
      // Standalone markers carry no length.
      if (
        marker === 0xff ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd9)
      ) {
        i += 2;
        continue;
      }
      const len = data.readUInt16BE(i + 2);
      // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return {
          height: data.readUInt16BE(i + 5),
          width: data.readUInt16BE(i + 7),
        };
      }
      if (len < 2) return undefined;
      i += 2 + len;
    }
  }
  return undefined;
}

/** Images API: "Images with less than 36,152,320 pixels." */
export const MAX_IMAGE_PIXELS = 36_152_320;

function withSize(t: Omit<Thumbnail, 'width' | 'height'>): Thumbnail {
  const size = imageSize(t.data);
  if (size && size.width * size.height >= MAX_IMAGE_PIXELS) {
    throw new Error(
      `The thumbnail is ${size.width} x ${size.height} px; LinkedIn's Images API takes fewer ` +
        `than ${MAX_IMAGE_PIXELS.toLocaleString('en-US')} pixels.`,
    );
  }
  return size ? { ...t, ...size } : t;
}

// ──────────────────────────────────────────────────────────────────────────────
// Getting the thumbnail
// ──────────────────────────────────────────────────────────────────────────────

/** A local image file, read and hashed the same way as an attached image. */
export function readThumbnail(path: string): Thumbnail {
  const m = inspectMedia('image', path);
  const sniffed = sniffImageType(m.data);
  if (!sniffed) {
    throw new Error(
      `${m.name} does not look like a JPG, PNG or GIF, the formats LinkedIn accepts.`,
    );
  }
  return withSize({ ...m, type: sniffed, from: path });
}

/** Whether an IP address is this machine, a private or shared network,
 *  link-local, multicast or reserved: anywhere a thumbnail must not come from.
 *  IPv6 forms that embed an IPv4 address (mapped, compatible, NAT64, 6to4) are
 *  judged by the IPv4 address they carry. */
export function isNonPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (v !== 6) return true;
  const g = expandIpv6(ip);
  if (!g) return true;
  const v4 = (hi: number, lo: number) =>
    `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  const zero = (from: number, to: number) =>
    g.slice(from, to).every((x) => x === 0);
  if (zero(0, 8) || (zero(0, 7) && g[7] === 1)) return true; // :: and ::1
  if (zero(0, 5) && g[5] === 0xffff) return isNonPublicAddress(v4(g[6], g[7]));
  if (zero(0, 6)) return isNonPublicAddress(v4(g[6], g[7])); // ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6))
    return isNonPublicAddress(v4(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return isNonPublicAddress(v4(g[1], g[2])); // 6to4
  return (
    (g[0] & 0xfe00) === 0xfc00 || // unique local fc00::/7
    (g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (g[0] & 0xffc0) === 0xfec0 || // site-local fec0::/10
    (g[0] & 0xff00) === 0xff00 // multicast
  );
}

/** Eight 16-bit groups, or undefined when the text is not an IPv6 address. */
function expandIpv6(ip: string): number[] | undefined {
  let s = ip.toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number);
    s = `${s.slice(0, -dotted[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return undefined;
  const parse = (p: string) =>
    p ? p.split(':').map((x) => parseInt(x, 16)) : [];
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const g = [...head, ...Array(Math.max(fill, 0)).fill(0), ...tail];
  return g.length === 8 &&
    g.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff)
    ? g
    : undefined;
}

/** How a host name becomes addresses. Replaceable in tests, which run offline. */
export const resolver = {
  lookup: async (host: string): Promise<string[]> =>
    (await lookup(host, { all: true, verbatim: true })).map((r) => r.address),
};

/** Refuse a thumbnail URL that is not public https: wrong scheme, a user name
 *  or password, or a host that is, or resolves to, a non-public address. Run
 *  on the first URL and on every redirect before it is requested. The name is
 *  resolved here and again by fetch, so a DNS answer that changes in between
 *  is not covered; the request carries no credential either way. */
async function assertFetchable(raw: string, what: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${what} "${raw}" is not a valid URL.`);
  }
  if (u.protocol !== 'https:') {
    throw new Error(
      `${what} must be https (got ${u.protocol}//${u.hostname}).`,
    );
  }
  if (u.username || u.password) {
    throw new Error(`${what} must not carry a user name or password.`);
  }
  const host = u.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');
  const refuse = () =>
    new Error(
      `${what} points at ${u.hostname}, a local or private address. Use a public https URL ` +
        'or a local file path.',
    );
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  )
    throw refuse();
  if (isIP(host)) {
    if (isNonPublicAddress(host)) throw refuse();
    return u;
  }
  let addresses: string[];
  try {
    addresses = await resolver.lookup(host);
  } catch {
    throw new Error(`${what}: the host ${u.hostname} does not resolve.`);
  }
  if (!addresses.length || addresses.some(isNonPublicAddress)) throw refuse();
  return u;
}

/** At most this many redirects are followed, each one checked first. */
export const MAX_THUMBNAIL_REDIRECTS = 5;

/** Download the thumbnail the person named. A plain GET: no Authorization, no
 *  cookie, nothing about the user or the Page is sent. Redirects are followed
 *  by hand, so each hop is checked before it is requested, and the body is
 *  read as a stream and cut off at the size cap, whatever the headers say. */
export async function fetchThumbnail(url: string): Promise<Thumbnail> {
  const signal = AbortSignal.timeout(THUMBNAIL_FETCH_TIMEOUT_MS);
  let u = await assertFetchable(url, 'article_thumbnail');
  let res: Response;
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(u.toString(), {
        method: 'GET',
        headers: { Accept: 'image/png, image/jpeg, image/gif' },
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not download the thumbnail from ${u.hostname}: ${why}`,
      );
    }
    if (res.status < 300 || res.status > 399) break;
    const location = res.headers.get('location');
    await res.body?.cancel().catch(() => undefined);
    if (!location) {
      throw new Error(
        `Could not download the thumbnail: ${u.hostname} answered HTTP ${res.status} with no ` +
          'redirect target.',
      );
    }
    if (hop >= MAX_THUMBNAIL_REDIRECTS) {
      throw new Error(
        `The thumbnail URL redirected more than ${MAX_THUMBNAIL_REDIRECTS} times.`,
      );
    }
    u = await assertFetchable(
      new URL(location, u).toString(),
      'The thumbnail redirect',
    );
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(
      `Could not download the thumbnail: ${u.hostname} answered HTTP ${res.status}.`,
    );
  }
  const data = await readCapped(res, MAX_THUMBNAIL_DOWNLOAD_BYTES);
  if (!data.length)
    throw new Error('The thumbnail URL returned an empty file.');
  const type = sniffImageType(data);
  if (!type) {
    const ct = res.headers.get('content-type') ?? 'unknown type';
    throw new Error(
      `The thumbnail at ${u.hostname} is not a JPG, PNG or GIF (${ct}). LinkedIn accepts only ` +
        'those three; WebP and SVG are refused. Point to a JPG or PNG version, or download it ' +
        'and pass a local file.',
    );
  }
  const raw = basename(new URL(url).pathname);
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    name = raw;
  }
  return withSize({
    kind: 'image',
    path: url,
    name: name || 'thumbnail',
    type,
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
    from: url,
  });
}

/** The body, decoded, stopping the read as soon as it passes `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const tooBig = () =>
    new Error(
      `The thumbnail is over ${max / 1048576} MB, the limit for a thumbnail.`,
    );
  const declared = Number(res.headers.get('content-length') ?? '');
  if (declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw tooBig();
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw tooBig();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/** Lines the preview shows about the thumbnail's proportions. Advice only: the
 *  API takes any JPG, PNG or GIF under its pixel limit. */
export function thumbnailAdvice(t: Thumbnail): string[] {
  if (!t.width || !t.height) {
    return [
      'NOTE:      the thumbnail size could not be read. LinkedIn recommends 1.91:1 ' +
        '(1200 x 627 px) for a link preview.',
    ];
  }
  const out: string[] = [];
  if (t.width < MIN_LARGE_WIDTH) {
    out.push(
      `NOTE:      the thumbnail is ${t.width} px wide. LinkedIn shows an image 200 px wide or ` +
        'less as a small square at the left of the card, not as a large preview.',
    );
  }
  const ratio = t.width / t.height;
  if (Math.abs(ratio - RECOMMENDED_RATIO) / RECOMMENDED_RATIO > 0.05) {
    out.push(
      `NOTE:      the thumbnail is ${ratio.toFixed(2)}:1. LinkedIn recommends 1.91:1 ` +
        '(1200 x 627 px) for a link preview; other proportions are shown with padding.',
    );
  }
  return out;
}
