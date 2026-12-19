// How X measures a post, and what it costs, computed locally and for free.
//
// X has no endpoint that validates a post without publishing it, and every
// publish is billed. So the preview counts here, with the rules X documents
// (docs.x.com/fundamentals/counting-characters, read 2026-12-11), and X stays
// the final judge: a post it refuses is not billed.
//
// THE COUNT. X counts a "weighted length", at most 280:
//   · the text is normalized to Unicode NFC first;
//   · every link counts as 23, whatever its length (X wraps it in t.co);
//   · an emoji counts as 2, even when it is several code points joined;
//   · a code point in the ranges below counts as 1 (Latin, accents, most
//     punctuation); any other code point counts as 2 (CJK, for example).
// These are the values of X's open-source twitter-text configuration (v3).
//
// THE LINKS. X turns into a link anything that looks like one: a full
// https:// address, and also a bare domain such as pappcorn.com. A post with
// any link is billed at the higher rate, so the preview lists every link it
// found. Detection here leans on the side of finding a link: overcounting
// warns too early, undercounting would surprise the bill.

export const MAX_WEIGHTED_LENGTH = 280;
export const URL_WEIGHT = 23;

/** Code point ranges that weigh 1. Everything else weighs 2. */
const LIGHT_RANGES: Array<[number, number]> = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
];

/** X's prices per created post, US dollars, from docs.x.com/x-api/getting-
 *  started/pricing (read 2026-12-11; X's changelog moved the link price on
 *  2026-04-20). X says current rates live in its developer console, so these
 *  are shown as what the pricing page said, not as a quote. */
export const PRICE_USD = { post: 0.015, postWithLink: 0.2 } as const;
export const PRICES_CHECKED = '2026-12-11';

// Top-level domains a bare domain is recognized with. X links every IANA TLD;
// this errs toward counting a link, because undercounting would surprise the
// bill. Country codes are the real IANA set (as in twitter-text's validCCTLD),
// so .js or .ts never count while every LATAM code does; a single label on one
// without a path is then left out by isShortCcDomain, as X does. The generic
// ones are listed: the original set plus the newer ones people actually use. A
// full https:// address is always recognized, whatever its TLD.
const COUNTRY_TLDS =
  'ac ad ae af ag ai al am ao aq ar as at au aw ax az ba bb bd be bf bg bh bi bj bm bn bo bq br bs bt bw by bz ca cc cd cf cg ch ci ck cl cm cn co cr cu cv cw cx cy cz de dj dk dm do dz ec ee eg er es et eu fi fj fk fm fo fr ga gb gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh si sk sl sm sn so sr ss st su sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug uk us uy uz va vc ve vg vi vn vu wf ws ye yt za zm zw'.split(
    ' ',
  );

const GENERIC_TLDS = [
  'com',
  'net',
  'org',
  'edu',
  'gov',
  'mil',
  'int',
  'info',
  'biz',
  'name',
  'pro',
  'mobi',
  'aero',
  'coop',
  'museum',
  'jobs',
  'travel',
  'tel',
  'asia',
  'cat',
  'xyz',
  'tech',
  'dev',
  'app',
  'blog',
  'news',
  'lat',
  'site',
  'store',
  'studio',
  'online',
  'shop',
  'cloud',
  'digital',
  'agency',
  'media',
  'live',
  'page',
  'world',
  'company',
  'solutions',
  'academy',
  'design',
  'email',
  'link',
  'art',
  'club',
  'space',
  'website',
  'today',
  'network',
  'systems',
  'software',
  'consulting',
  'marketing',
  'life',
  'global',
  'group',
  'one',
  'top',
  'run',
  'build',
  'codes',
  'tools',
  'works',
  'zone',
  'team',
  'center',
  'events',
  'social',
  'blue',
  'red',
  'fun',
  'land',
  'wiki',
  'ventures',
  'capital',
  'finance',
  'money',
  'bank',
  'legal',
  'health',
  'care',
  'school',
  'university',
  'education',
  'courses',
  'games',
  'video',
];
const TLD = `(?:${[...GENERIC_TLDS, ...COUNTRY_TLDS].join('|')})`;

const PROTOCOL_URL = /\bhttps?:\/\/[^\s<>"]+/giu;
const BARE_DOMAIN = new RegExp(
  String.raw`(?<![\p{L}\p{N}@#$._/-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+${TLD}(?![\p{L}\p{N}-])(?:/[^\s<>"]*)?`,
  'giu',
);
/** Punctuation that ends a sentence rather than a link. */
const TRAILING = /[.,;:!?¡¿)\]}'"»”’…]+$/u;

/** One label and a country-code TLD, with no path: `socket.io`, `install.sh`.
 *  X does not link these (twitter-text's invalidShortDomain), so file names
 *  that end in a ccTLD stay plain text. With a path, `bit.ly/x`, they link. */
// twitter-text's validSpecialCCTLD: X links these even as one label with no
// path (pappcorn.co, empresa.tv).
const SPECIAL_CC = new Set(['co', 'tv']);

function isShortCcDomain(match: string): boolean {
  if (match.includes('/')) return false;
  const labels = match.split('.');
  return (
    labels.length === 2 &&
    labels[1].length === 2 &&
    !SPECIAL_CC.has(labels[1].toLowerCase())
  );
}

export interface LinkSpan {
  start: number;
  end: number;
  url: string;
}

/** Every link X will make of this text, in order, as UTF-16 offsets into the
 *  NFC-normalized text. */
export function findLinks(input: string): LinkSpan[] {
  const text = input.normalize('NFC');
  const spans: LinkSpan[] = [];
  const add = (start: number, raw: string) => {
    const url = raw.replace(TRAILING, '');
    if (!url) return;
    const end = start + url.length;
    if (spans.some((s) => start < s.end && end > s.start)) return;
    spans.push({ start, end, url });
  };
  for (const m of text.matchAll(PROTOCOL_URL)) add(m.index ?? 0, m[0]);
  for (const m of text.matchAll(BARE_DOMAIN)) {
    if (!isShortCcDomain(m[0].replace(TRAILING, ''))) add(m.index ?? 0, m[0]);
  }
  return spans.sort((a, b) => a.start - b.start);
}

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

function codePointWeight(cp: number): number {
  return LIGHT_RANGES.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2;
}

function plainWeight(text: string): number {
  let n = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (EMOJI.test(segment)) {
      n += 2;
      continue;
    }
    for (const ch of segment) n += codePointWeight(ch.codePointAt(0) ?? 0);
  }
  return n;
}

export interface Measure {
  /** X's weighted length. */
  length: number;
  links: string[];
  /** What X's pricing page says this post costs. */
  priceUsd: number;
}

export function measure(input: string): Measure {
  const text = input.normalize('NFC');
  const spans = findLinks(text);
  let length = 0;
  let at = 0;
  for (const s of spans) {
    length += plainWeight(text.slice(at, s.start)) + URL_WEIGHT;
    at = s.end;
  }
  length += plainWeight(text.slice(at));
  return {
    length,
    links: spans.map((s) => s.url),
    priceUsd: spans.length ? PRICE_USD.postWithLink : PRICE_USD.post,
  };
}

export function formatUsd(n: number): string {
  return `US$${n.toFixed(3).replace(/0$/, '')}`;
}
