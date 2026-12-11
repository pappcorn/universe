// X's weighted length, link detection and price, computed locally. The preview
// is the only check before a billed publish, so the cases that move money or
// get a post refused are pinned here.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  findLinks,
  formatUsd,
  MAX_WEIGHTED_LENGTH,
  measure,
  PRICE_USD,
} from '../src/text';

describe('weighted length', () => {
  it('counts Latin text, accents and common punctuation as 1', () => {
    assert.equal(measure('hola').length, 4);
    assert.equal(measure('árbol ñ — “comillas” ¿sí?').length, 25);
  });

  it('allows exactly 280 and no more', () => {
    assert.equal(measure('a'.repeat(280)).length, MAX_WEIGHTED_LENGTH);
    assert.equal(measure('a'.repeat(281)).length, 281);
  });

  it('counts an emoji as 2, even when it is several code points joined', () => {
    assert.equal(measure('✨').length, 2);
    assert.equal(measure('👨‍👩‍👧').length, 2, 'a ZWJ family is one emoji');
    assert.equal(measure('🇨🇴').length, 2, 'a flag is one emoji');
    assert.equal(measure('👍🏽').length, 2, 'a skin tone joins its emoji');
  });

  it('counts CJK as 2 per character', () => {
    assert.equal(measure('日本語').length, 6);
  });

  it('normalizes to NFC first, so a decomposed accent counts once', () => {
    assert.equal(measure('á').length, 1);
  });
});

describe('links', () => {
  it('counts any link as 23, whatever its length', () => {
    const long = `https://pappcorn.com/blog/${'x'.repeat(200)}`;
    const m = measure(`Lee: ${long}`);
    assert.equal(m.length, 5 + 23);
    assert.deepEqual(m.links, [long]);
  });

  it('leaves sentence punctuation out of the link', () => {
    assert.deepEqual(
      findLinks('mira https://pappcorn.com/blog/a).').map((l) => l.url),
      ['https://pappcorn.com/blog/a'],
    );
    assert.deepEqual(
      findLinks('(ver pappcorn.com).').map((l) => l.url),
      ['pappcorn.com'],
    );
  });

  it('finds a bare domain, which X links too', () => {
    const m = measure('visita pappcorn.com/blog hoy');
    assert.deepEqual(m.links, ['pappcorn.com/blog']);
    assert.equal(m.length, 7 + 23 + 4);
  });

  it('does not take an email, a version or a file name for a link', () => {
    for (const t of [
      'escribe a hola@pappcorn.com',
      'node v20.1 y node.js',
      'abre config.md y README.txt',
      'corre install.sh, setup.py y mira socket.io',
      'el hashtag #pappcorn.com',
      'edita next.config.js e index.d.ts',
      'corre Node.js/Bun y Deno.ts/x',
      'e.g. y etc.',
    ])
      assert.deepEqual(findLinks(t), [], t);
  });

  it('finds bare domains on LATAM country codes and newer generic TLDs', () => {
    for (const d of [
      'pappcorn.lat',
      'blog.empresa.gt',
      'tienda.com.cr',
      'pappcorn.studio',
      'empresa.online/precios',
      'sitio.hn/x',
      'pappcorn.co',
      'empresa.tv',
    ])
      assert.deepEqual(measure(`lee ${d} hoy`).links, [d], d);
  });

  it('links a short country-code domain once it has a path, as X does', () => {
    assert.deepEqual(
      findLinks('mira bit.ly/abc'),
      ['bit.ly/abc'].map((url) => ({ start: 5, end: 15, url })),
    );
    assert.deepEqual(measure('lee pappcorn.com').links, ['pappcorn.com']);
    assert.deepEqual(measure('lee blog.pappcorn.co').links, [
      'blog.pappcorn.co',
    ]);
  });

  it('counts the same link once, not once per pattern', () => {
    assert.equal(findLinks('https://pappcorn.com').length, 1);
  });
});

describe('price', () => {
  it('charges the link rate for any link, and the base rate otherwise', () => {
    assert.equal(measure('hola').priceUsd, PRICE_USD.post);
    assert.equal(measure('hola pappcorn.com').priceUsd, PRICE_USD.postWithLink);
    assert.equal(
      measure('a https://a.com b https://b.com').priceUsd,
      PRICE_USD.postWithLink,
      'one price per post, however many links',
    );
  });

  it('formats dollars without a misleading trailing zero', () => {
    assert.equal(formatUsd(0.2), 'US$0.20');
    assert.equal(formatUsd(0.015), 'US$0.015');
  });
});
