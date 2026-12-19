// MCP tool registration. Tools are thin wrappers over core.ts: validate input,
// call core, format a human-readable result with ids and links included.
//
// Transport-agnostic: nothing here reads process.env or knows whether it is
// serving stdio. server.ts is what transports share.
//
// THE SURFACE IS SMALL ON PURPOSE. Three tools: one identity check, one read,
// one publish. The publish goes through the confirmation gate (gate.ts): a
// preview first, a single-use token second. The preview is computed locally
// (text.ts) because X has no way to check a post without publishing and
// billing it. Nothing deletes, edits or replies, and nothing runs on its own.

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { canRenew, loadConfig } from './config';
import {
  createPost,
  getCheckedAccount,
  listPosts,
  logAction,
  postUrl,
  type Account,
} from './core';
import { ConfirmationGate, fingerprint, refusal } from './gate';
import {
  formatUsd,
  MAX_WEIGHTED_LENGTH,
  measure,
  PRICE_USD,
  PRICES_CHECKED,
} from './text';

type TextResult = { content: Array<{ type: 'text'; text: string }> };

function ok(text: string): TextResult {
  return { content: [{ type: 'text', text }] };
}

function fail(err: unknown): TextResult {
  const msg = err instanceof Error ? err.message : String(err);
  return { content: [{ type: 'text', text: `ERROR: ${msg}` }] };
}

const indent = (s: string) => s.replace(/\n/g, '\n    ');

const CONFIRM_INSTRUCTIONS =
  'This is a PREVIEW. Nothing has been published and nothing was billed. Show the person ' +
  'you work for exactly the text above, and get an explicit yes. Then call this tool again ' +
  'with the SAME text plus confirm_token. Do not confirm on their behalf. If they change ' +
  'anything, even a comma, preview again.';

const OUTWARD =
  'OUTWARD-FACING: it publishes AS THE ACCOUNT, in public, X bills it, and this connector ' +
  'cannot delete or edit it afterwards. Two-phase: called without confirm_token it ' +
  'publishes nothing and returns a preview (exact text, X-weighted length, links found, ' +
  'price) plus a single-use confirm_token; show the preview to the human and call again ' +
  'with the same text and the token ONLY after their explicit yes. Never confirm on your own.';

/** What a preview resolved, stored with its confirm token (gate.ts). */
interface Plan {
  account: Account;
}

/** The fingerprint a confirm token binds to: the exact text, and the account
 *  it goes out as. */
export function contentFingerprint(account: Account, text: string): string {
  return fingerprint({ account: account.id, text });
}

export function registerTools(
  server: McpServer,
  gate: ConfirmationGate = new ConfirmationGate(),
): void {
  // ── whoami ────────────────────────────────────────────────────────────────
  server.registerTool(
    'x_whoami',
    {
      description:
        'Verify the X credential: returns the account this connector posts as (@handle, name, ' +
        'id), where the credential came from, and whether it renews on its own. Never prints ' +
        'any credential field. X bills the lookup (about US$0.01), once per server run.',
      inputSchema: {},
    },
    async () => {
      try {
        const cfg = loadConfig();
        const a = await getCheckedAccount();
        return ok(
          [
            `account:     @${a.username}${a.name ? ` (${a.name})` : ''}`,
            `id:          ${a.id}`,
            `url:         https://x.com/${a.username}`,
            `credential:  ${cfg.source}`,
            `renewal:     ${
              canRenew()
                ? 'refresh token: renews on its own (access tokens last 2 hours)'
                : 'none: the access token lasts 2 hours; run the setup for a renewable one'
            }`,
            `guard:       ${
              cfg.expectedUsername
                ? `refuses to post unless the token is @${cfg.expectedUsername}`
                : 'no expected account set (X_USERNAME, or --username in the setup)'
            }`,
            '',
            `Everything this connector publishes appears as @${a.username}.`,
          ].join('\n'),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ── list posts ────────────────────────────────────────────────────────────
  server.registerTool(
    'x_list_posts',
    {
      description:
        "List the account's own recent posts, newest first, without replies or reposts: id, " +
        'date, public metrics (impressions, likes, reposts, replies), link and text. Read-only. ' +
        'Use it to check whether an article was already shared before drafting a new post. X ' +
        'bills each post returned (about US$0.001 each; it returns at least 5).',
      inputSchema: {
        count: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe(
            'How many posts (1-100). Default 10. X returns and bills at least 5.',
          ),
      },
    },
    async ({ count }) => {
      try {
        const posts = await listPosts(count ?? 10);
        if (!posts.length) return ok('No posts found for this account.');
        return ok(
          posts
            .map((p) => {
              const m = p.metrics;
              return [
                p.id,
                `    ${p.createdAt ?? '(date unknown)'}${
                  m
                    ? ` · impressions ${m.impressions ?? 0} · likes ${m.likes ?? 0} · reposts ${
                        m.reposts ?? 0
                      } · replies ${m.replies ?? 0}`
                    : ''
                }`,
                `    ${p.url}`,
                `    ${indent(p.text)}`,
              ].join('\n');
            })
            .join('\n\n'),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  // ── publish a post ────────────────────────────────────────────────────────
  server.registerTool(
    'x_post',
    {
      description:
        'Publish a text post on X (links allowed; X shows a card from the linked page). ' +
        OUTWARD +
        ` X counts length its own way: at most ${MAX_WEIGHTED_LENGTH}, every link counts 23, ` +
        'an emoji 2. A post with any link costs much more than one without ' +
        `(${formatUsd(PRICE_USD.postWithLink)} vs ${formatUsd(PRICE_USD.post)} on X's ` +
        `pricing page, ${PRICES_CHECKED}); a bare domain like example.com counts as a link.`,
      inputSchema: {
        text: z
          .string()
          .min(1)
          .describe(
            'The post text, exactly as it should appear. Line breaks are kept. No markup: ' +
              '#hashtags and @handles are plain text that X links itself.',
          ),
        confirm_token: z
          .string()
          .optional()
          .describe(
            'Omit on the first call. Pass the token from the preview ONLY after the human said yes.',
          ),
      },
    },
    async (args) => {
      try {
        const text = args.text;
        if (!text.trim()) throw new Error('The text is empty.');
        const m = measure(text);
        if (m.length > MAX_WEIGHTED_LENGTH) {
          throw new Error(
            `The post is ${m.length} by X's count; X allows ${MAX_WEIGHTED_LENGTH}. ` +
              'Every link counts 23 and every emoji 2. Nothing was published.',
          );
        }

        if (args.confirm_token) {
          // The token first, checked against the account the preview resolved
          // and stored with it: a bad token is refused with no call to X.
          const claim = gate.claim<Plan>('post', args.confirm_token, (p) =>
            contentFingerprint(p.account, text),
          );
          if (claim.verdict !== 'ok') return ok(refusal(claim.verdict));
          const { account } = claim.payload as Plan;
          const id = await createPost(text);
          const url = postUrl(account.username, id);
          const log = logAction({
            action: 'post',
            account: account.username,
            id,
            url,
            text,
            priceUsd: m.priceUsd,
          });
          return ok(
            [
              `PUBLISHED as @${account.username}`,
              `post: ${id}`,
              `link: ${url}`,
              `billed: about ${formatUsd(m.priceUsd)} (X's pricing page, ${PRICES_CHECKED})`,
              log.logged
                ? `logged to ${log.path}`
                : `(not logged locally: ${log.error})`,
            ].join('\n'),
          );
        }

        const account = await getCheckedAccount();
        const token = gate.issue('post', contentFingerprint(account, text), {
          account,
        } satisfies Plan);
        return ok(
          [
            'PREVIEW — post on X',
            '',
            `As:        @${account.username}${account.name ? ` (${account.name})` : ''}`,
            'Audience:  public',
            `Length:    ${m.length} of ${MAX_WEIGHTED_LENGTH} (X's count: a link is 23, an emoji 2)`,
            ...(m.links.length
              ? [
                  `Links:     ${m.links.join('\n           ')}`,
                  "           X shows a card from the linked page's own preview tags.",
                ]
              : ['Links:     none']),
            `Price:     ${formatUsd(m.priceUsd)} ${
              m.links.length
                ? `(X's rate for a post with a link; ${formatUsd(PRICE_USD.post)} without)`
                : "(X's rate for a post without a link)"
            }, billed only if it publishes. Rates from X's pricing page, ${PRICES_CHECKED}.`,
            '',
            '──── text ────',
            text,
            '──────────────',
            '',
            CONFIRM_INSTRUCTIONS,
            `confirm_token: ${token}`,
          ].join('\n'),
        );
      } catch (err) {
        return fail(err);
      }
    },
  );
}
