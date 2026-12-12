// Article posts (a link card) end to end, against a fake LinkedIn and a fake
// web server for the thumbnail. What must hold:
//   1. The preview shows the whole card and uploads nothing, posts nothing.
//   2. The token is bound to every field of the card and to the thumbnail's
//      bytes: change any of them after the preview and nothing is published.
//   3. Confirming posts content.article in LinkedIn's documented shape, with
//      the thumbnail uploaded through the Images API.
//   4. A thumbnail URL is downloaded once, at preview, with no credential.

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

import {
  isolate,
  fakeLinkedIn,
  captureTools,
  tokenIn,
  tempDir,
  type Call,
} from './helpers';

const cleanup = isolate();
const files = tempDir();
after(() => {
  cleanup();
  files.cleanup();
});

import {
  imageSize,
  isNonPublicAddress,
  MAX_THUMBNAIL_DOWNLOAD_BYTES,
  resolver,
  sniffImageType,
} from '../src/article';
import { UPLOAD_POLL } from '../src/core';
import { registerTools } from '../src/tools';

UPLOAD_POLL.intervalMs = 0;

// Tests run offline: names resolve from this table, public unless listed.
const dns: Record<string, string[]> = { 'rebind.example.net': ['10.0.0.5'] };
resolver.lookup = async (host: string) => dns[host] ?? ['203.0.113.10'];

/** A PNG header: enough for the type and size to be read. */
function png(width: number, height: number, salt = ''): Buffer {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return Buffer.concat([b, Buffer.from(salt)]);
}

const THUMB_URL = 'https://media.example.org/blog/og-card.png';
let thumbBody: Buffer = png(1200, 627);
let thumbType = 'image/png';
/** path → Location, for hosts that redirect. */
const redirects: Record<string, string> = {};

const li = fakeLinkedIn((c: Call) => {
  const u = new URL(c.url);
  if (redirects[c.url]) {
    return { status: 302, headers: { location: redirects[c.url] } };
  }
  if (u.hostname === 'media.example.org' || u.hostname === 'cdn.example.org') {
    return { bytes: thumbBody, headers: { 'content-type': thumbType } };
  }
  if (u.pathname === '/rest/organizations/1234567') {
    return { json: { localizedName: 'Example Co', vanityName: 'example-co' } };
  }
  if (u.pathname === '/rest/posts' && c.method === 'POST') {
    return {
      status: 201,
      json: undefined,
      headers: { 'x-restli-id': 'urn:li:share:7000000000000000009' },
    };
  }
  if (
    u.pathname === '/rest/images' &&
    u.search === '?action=initializeUpload'
  ) {
    return {
      json: {
        value: {
          uploadUrl:
            'https://www.linkedin.com/dms-uploads/abc/uploaded-image/0',
          image: 'urn:li:image:C4E10AQThumb0001',
        },
      },
    };
  }
  if (c.method === 'PUT' && u.pathname.startsWith('/dms-uploads/'))
    return { status: 201 };
  if (u.pathname.startsWith('/rest/images/')) {
    return { json: { status: 'AVAILABLE' } };
  }
  return undefined;
});
after(li.restore);

const call = captureTools(registerTools as never);

const posts = () =>
  li.calls.filter((c) => c.method === 'POST' && c.url.endsWith('/rest/posts'));
const uploads = () => li.calls.filter((c) => c.method === 'PUT');
const offLinkedIn = () =>
  li.calls.filter((c) => {
    const host = new URL(c.url).hostname;
    return host !== 'linkedin.com' && !host.endsWith('.linkedin.com');
  });
const thumbGets = () =>
  li.calls.filter((c) => new URL(c.url).hostname === 'media.example.org');

beforeEach(() => {
  li.calls.length = 0;
  thumbBody = png(1200, 627);
  thumbType = 'image/png';
  for (const k of Object.keys(redirects)) delete redirects[k];
});

const card = {
  text: 'Nuevo artículo en el blog.',
  article_url: 'https://www.example.org/blog/a-post',
  article_title: 'How we ship small, auditable connectors',
  article_description: 'A short read on keeping the tool surface small.',
  article_thumbnail: THUMB_URL,
  article_thumbnail_alt_text: 'The article cover',
};

describe('linkedin_post — article card, preview', () => {
  it('shows the whole card and publishes and uploads nothing', async () => {
    const out = await call('linkedin_post', card);
    assert.match(out, /^PREVIEW — post on LinkedIn/);
    assert.match(out, /Card:      article link preview/);
    assert.match(
      out,
      /  URL:          https:\/\/www\.example\.org\/blog\/a-post/,
    );
    assert.match(
      out,
      /  Title:        How we ship small, auditable connectors/,
    );
    assert.match(out, /  Description:  A short read on keeping/);
    assert.match(
      out,
      /  Thumbnail:    og-card\.png \(PNG, 1200 x 627 px, 0 KB\) from https:\/\/media\.example\.org\/blog\/og-card\.png/,
    );
    assert.match(out, /  Thumb sha256: [a-f0-9]{64}/);
    assert.match(out, /  Thumb alt:    The article cover/);
    assert.doesNotMatch(out, /NOTE:/, 'a 1.91:1 thumbnail draws no advice');
    assert.equal(posts().length, 0);
    assert.equal(uploads().length, 0);
  });

  it('downloads a thumbnail URL with no credential', async () => {
    await call('linkedin_post', card);
    assert.equal(thumbGets().length, 1);
    const h = thumbGets()[0].headers;
    assert.equal(h.Authorization, undefined);
    assert.equal(h.authorization, undefined);
    assert.equal(h.Cookie, undefined);
  });

  it('advises on a thumbnail that is not 1.91:1, or too narrow', async () => {
    thumbBody = png(150, 150);
    const out = await call('linkedin_post', card);
    assert.match(out, /NOTE:      the thumbnail is 150 px wide/);
    assert.match(
      out,
      /NOTE:      the thumbnail is 1\.00:1\. LinkedIn recommends 1\.91:1/,
    );
  });

  it('says so when there is no thumbnail', async () => {
    const {
      article_thumbnail: _t,
      article_thumbnail_alt_text: _a,
      ...bare
    } = card;
    const out = await call('linkedin_post', bare);
    assert.match(out, /  Thumbnail:    \(none\)/);
    assert.match(out, /NOTE:      no thumbnail/);
  });

  it('refuses an article together with an image or a document', async () => {
    const img = join(files.dir, 'x.png');
    writeFileSync(img, png(10, 10));
    const out = await call('linkedin_post', { ...card, image_path: img });
    assert.match(out, /^ERROR: A post carries one kind of content/);
    assert.equal(thumbGets().length, 0);
  });

  it('refuses card fields without article_url or article_title', async () => {
    assert.match(
      await call('linkedin_post', { text: 'x', article_title: 'T' }),
      /^ERROR: An article card needs both article_url and article_title/,
    );
    assert.match(
      await call('linkedin_post', { text: 'x', article_url: card.article_url }),
      /^ERROR: An article card needs both/,
    );
  });

  it('refuses a title of 400 characters or more', async () => {
    const out = await call('linkedin_post', {
      ...card,
      article_title: 'a'.repeat(400),
    });
    assert.match(out, /^ERROR: article_title is 400 characters/);
  });

  it('refuses, before any download, a post too long for LinkedIn with a thumbnail', async () => {
    const out = await call('linkedin_post', {
      ...card,
      text: '('.repeat(1600),
    });
    assert.match(out, /^ERROR: .*has a card thumbnail attached\./s);
    assert.equal(thumbGets().length, 0);
  });

  it('refuses a non-http article_url', async () => {
    const out = await call('linkedin_post', {
      ...card,
      article_url: 'ftp://example.org/x',
    });
    assert.match(out, /^ERROR: article_url must be an http or https URL/);
  });

  it('refuses a thumbnail URL that is not https, or is local', async () => {
    for (const bad of [
      'http://media.example.org/og.png',
      'https://localhost/og.png',
      'https://127.0.0.1/og.png',
      'https://192.168.1.10/og.png',
      'https://[::1]/og.png',
      'https://localhost./og.png',
      'https://[::127.0.0.1]/og.png',
      'https://[::ffff:10.0.0.1]/og.png',
      'https://[fe90::1]/og.png',
      'https://printer.local/og.png',
      'https://rebind.example.net/og.png',
    ]) {
      const out = await call('linkedin_post', {
        ...card,
        article_thumbnail: bad,
      });
      assert.match(
        out,
        /^ERROR: article_thumbnail (must be https|points at)/,
        bad,
      );
    }
    assert.equal(
      offLinkedIn().length,
      0,
      'no request leaves for a refused host',
    );
  });

  it('follows a redirect to another public https host', async () => {
    redirects[THUMB_URL] = 'https://cdn.example.org/og.png';
    const out = await call('linkedin_post', card);
    assert.match(out, /^PREVIEW/);
    assert.deepEqual(
      offLinkedIn().map((c) => c.url),
      [THUMB_URL, 'https://cdn.example.org/og.png'],
    );
  });

  it('checks every redirect before requesting it', async () => {
    for (const target of [
      'http://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/admin',
      'https://rebind.example.net/x.png',
      '/../../og.png?x=1'.replace('/../..', 'http://media.example.org'),
    ]) {
      li.calls.length = 0;
      redirects[THUMB_URL] = target;
      const out = await call('linkedin_post', card);
      assert.match(out, /^ERROR: The thumbnail redirect/, target);
      assert.deepEqual(
        offLinkedIn().map((c) => c.url),
        [THUMB_URL],
        `${target} is never requested`,
      );
    }
  });

  it('stops after too many redirects', async () => {
    for (let i = 0; i < 7; i++)
      redirects[`https://cdn.example.org/${i}.png`] =
        `https://cdn.example.org/${i + 1}.png`;
    redirects[THUMB_URL] = 'https://cdn.example.org/0.png';
    const out = await call('linkedin_post', card);
    assert.match(out, /^ERROR: The thumbnail URL redirected more than 5 times/);
  });

  it('cuts off a body over the cap, with no Content-Length', async () => {
    thumbBody = Buffer.concat([
      png(1200, 627),
      Buffer.alloc(MAX_THUMBNAIL_DOWNLOAD_BYTES),
    ]);
    const out = await call('linkedin_post', card);
    assert.match(out, /^ERROR: The thumbnail is over 10 MB/);
    assert.doesNotMatch(out, /confirm_token/);
  });

  it('keeps a file name with a stray % as it is', async () => {
    const out = await call('linkedin_post', {
      ...card,
      article_thumbnail: 'https://media.example.org/50%off.png',
    });
    assert.match(out, /Thumbnail:    50%off\.png \(PNG/);
  });

  it('refuses a thumbnail that is not JPG, PNG or GIF (WebP)', async () => {
    thumbBody = Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'latin1');
    thumbType = 'image/webp';
    const out = await call('linkedin_post', card);
    assert.match(
      out,
      /^ERROR: The thumbnail at media\.example\.org is not a JPG, PNG or GIF \(image\/webp\)/,
    );
    assert.doesNotMatch(out, /confirm_token/);
  });
});

describe('linkedin_post — article card, confirmation', () => {
  it('uploads the thumbnail and posts content.article as documented', async () => {
    const preview = await call('linkedin_post', card);
    const out = await call('linkedin_post', {
      ...card,
      confirm_token: tokenIn(preview),
    });
    assert.match(out, /^PUBLISHED/);
    assert.equal(posts().length, 1);
    assert.equal(uploads().length, 1);
    assert.equal(thumbGets().length, 1, 'downloaded once, at preview');
    assert.deepEqual(uploads()[0].rawBody, thumbBody);

    const body = posts()[0].body as { content: unknown; commentary: string };
    assert.deepEqual(body.content, {
      article: {
        source: 'https://www.example.org/blog/a-post',
        title: 'How we ship small, auditable connectors',
        description: 'A short read on keeping the tool surface small.',
        thumbnail: 'urn:li:image:C4E10AQThumb0001',
        thumbnailAltText: 'The article cover',
      },
    });
    assert.equal(body.commentary, 'Nuevo artículo en el blog.');
  });

  it('uploads the bytes that were previewed, even if the URL changed since', async () => {
    const approved = thumbBody;
    const preview = await call('linkedin_post', card);
    thumbBody = png(1200, 627, 'a-different-image');
    await call('linkedin_post', { ...card, confirm_token: tokenIn(preview) });
    assert.deepEqual(uploads()[0].rawBody, approved);
  });

  it('posts a card without a thumbnail', async () => {
    const {
      article_thumbnail: _t,
      article_thumbnail_alt_text: _a,
      ...bare
    } = card;
    const preview = await call('linkedin_post', bare);
    const out = await call('linkedin_post', {
      ...bare,
      confirm_token: tokenIn(preview),
    });
    assert.match(out, /^PUBLISHED/);
    assert.equal(uploads().length, 0);
    assert.deepEqual((posts()[0].body as { content: unknown }).content, {
      article: {
        source: 'https://www.example.org/blog/a-post',
        title: 'How we ship small, auditable connectors',
        description: 'A short read on keeping the tool surface small.',
      },
    });
  });

  for (const [field, value] of [
    ['article_url', 'https://www.example.org/blog/another-post'],
    ['article_title', 'A different title'],
    ['article_description', 'A different description'],
    ['article_thumbnail', 'https://media.example.org/blog/other.png'],
    ['article_thumbnail_alt_text', 'Different alt'],
  ] as const) {
    it(`refuses when ${field} changed after the preview`, async () => {
      const preview = await call('linkedin_post', card);
      const out = await call('linkedin_post', {
        ...card,
        [field]: value,
        confirm_token: tokenIn(preview),
      });
      assert.match(out, /^REFUSED/);
      assert.equal(uploads().length, 0);
      assert.equal(posts().length, 0);
    });
  }

  it('refuses when a local thumbnail file changed after the preview', async () => {
    const path = join(files.dir, 'cover.png');
    writeFileSync(path, png(1200, 627, 'approved'));
    const args = { ...card, article_thumbnail: path };
    const preview = await call('linkedin_post', args);
    assert.match(preview, /Thumbnail:    cover\.png \(PNG, 1200 x 627 px/);
    assert.equal(thumbGets().length, 0, 'a local file is never fetched');
    writeFileSync(path, png(1200, 627, 'swapped'));
    const out = await call('linkedin_post', {
      ...args,
      confirm_token: tokenIn(preview),
    });
    assert.match(out, /^REFUSED/);
    assert.equal(uploads().length, 0);
    assert.equal(posts().length, 0);
  });

  it('publishes with a local thumbnail', async () => {
    const path = join(files.dir, 'cover2.png');
    writeFileSync(path, png(1200, 627));
    const args = { ...card, article_thumbnail: path };
    const preview = await call('linkedin_post', args);
    const out = await call('linkedin_post', {
      ...args,
      confirm_token: tokenIn(preview),
    });
    assert.match(out, /^PUBLISHED/);
    assert.equal(uploads().length, 1);
  });
});

describe('isNonPublicAddress', () => {
  it('refuses local, private, link-local, multicast and embedded forms', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::7f00:1',
      '::ffff:7f00:1',
      '::ffff:10.0.0.1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'fe90::1',
      'febf::1',
      'fec0::1',
      'ff02::1',
      '64:ff9b::a00:1',
      '2002:a00:1::1',
    ])
      assert.equal(isNonPublicAddress(ip), true, ip);
  });

  it('accepts public addresses', () => {
    for (const ip of [
      '203.0.113.10',
      '8.8.8.8',
      '2606:4700::1111',
      '2002:808:808::1',
    ])
      assert.equal(isNonPublicAddress(ip), false, ip);
  });
});

describe('thumbnail bytes', () => {
  it('reads a JPEG size from its SOF marker', () => {
    const jpeg = Buffer.from([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x04,
      0x00,
      0x00, // APP0, 2 bytes of payload
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x02,
      0x73,
      0x04,
      0xb0, // SOF0: 627 x 1200
      0x03,
      0x01,
      0x22,
      0x00,
      0x02,
      0x11,
      0x01,
      0x03,
      0x11,
      0x01,
    ]);
    assert.equal(sniffImageType(jpeg), 'JPG');
    assert.deepEqual(imageSize(jpeg), { width: 1200, height: 627 });
  });

  it('reads a GIF size', () => {
    const gif = Buffer.concat([
      Buffer.from('GIF89a', 'latin1'),
      Buffer.from([0xb0, 0x04, 0x73, 0x02]),
    ]);
    assert.deepEqual(imageSize(gif), { width: 1200, height: 627 });
  });

  it('does not take WebP or SVG for an image LinkedIn accepts', () => {
    assert.equal(
      sniffImageType(Buffer.from('RIFF....WEBPVP8 ', 'latin1')),
      undefined,
    );
    assert.equal(sniffImageType(Buffer.from('<svg xmlns="x"/>')), undefined);
  });
});
