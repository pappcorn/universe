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

/** Hosts a thumbnail URL may not name: this machine and private networks. The
 *  check is on the literal host; it keeps an assistant from being steered into
 *  publishing something from the local network, not a full SSRF defense. */
function refusedHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local'))
    return true;
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (v === 6) {
    return (
      h === '::' ||
      h === '::1' ||
      h.startsWith('fc') ||
      h.startsWith('fd') ||
      h.startsWith('fe80') ||
      h.startsWith('::ffff:')
    );
  }
  return false;
}

function assertFetchable(raw: string, what: string): URL {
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
  if (refusedHost(u.hostname)) {
    throw new Error(
      `${what} points at ${u.hostname}, a local or private address. Use a public https URL ` +
        'or a local file path.',
    );
  }
  return u;
}

/** Download the thumbnail the person named. A plain GET: no Authorization, no
 *  cookie, nothing about the user or the Page is sent. */
export async function fetchThumbnail(url: string): Promise<Thumbnail> {
  const u = assertFetchable(url, 'article_thumbnail');
  let res: Response;
  try {
    res = await fetch(u.toString(), {
      method: 'GET',
      headers: { Accept: 'image/png, image/jpeg, image/gif' },
      redirect: 'follow',
      signal: AbortSignal.timeout(THUMBNAIL_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Could not download the thumbnail from ${u.hostname}: ${why}`,
    );
  }
  // A redirect may not leave https or land on a local address.
  if (res.url) assertFetchable(res.url, 'The thumbnail redirect');
  if (!res.ok) {
    throw new Error(
      `Could not download the thumbnail: ${u.hostname} answered HTTP ${res.status}.`,
    );
  }
  const declared = Number(res.headers.get('content-length') ?? '');
  if (declared > MAX_THUMBNAIL_DOWNLOAD_BYTES) {
    throw new Error(
      `The thumbnail is ${(declared / 1048576).toFixed(1)} MB; the limit for a thumbnail is ` +
        `${MAX_THUMBNAIL_DOWNLOAD_BYTES / 1048576} MB.`,
    );
  }
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_THUMBNAIL_DOWNLOAD_BYTES) {
    throw new Error(
      `The thumbnail is over ${MAX_THUMBNAIL_DOWNLOAD_BYTES / 1048576} MB.`,
    );
  }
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
  const name = decodeURIComponent(basename(u.pathname)) || 'thumbnail';
  return withSize({
    kind: 'image',
    path: url,
    name,
    type,
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
    from: url,
  });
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
