// Typed X operations — the shared core behind tools.ts (MCP) and cli.ts. Each
// function is one deliberate thing the connector can do as the account.
// There is no delete and no edit: a published post is removed by a human in X
// itself (CONTRIBUTING rule 5 — destructive operations stay out). There are no
// replies either: since 2026-02-23 X lets the API reply only where the author
// of the post summoned the replier, and quoting needs an Enterprise plan.
//
// Endpoints, X API v2, checked against docs.x.com on 2026-12-11:
//   me      GET  /2/users/me                       billed as User: Read
//   posts   GET  /2/users/{id}/tweets              billed as Owned Read
//   post    POST /2/tweets                         billed per post (text.ts)

import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';

import { request, XApiError } from './api';
import { envPath, loadConfig, XAccessError } from './config';

// ──────────────────────────────────────────────────────────────────────────────
// Account
// ──────────────────────────────────────────────────────────────────────────────

export interface Account {
  id: string;
  username: string;
  name?: string;
}

// The account behind the token does not change while the process runs, and
// each lookup is billed, so it is fetched once per process.
let me: Promise<Account> | null = null;

export function getAccount(): Promise<Account> {
  if (!me) {
    me = (async () => {
      const res = await request<{
        data?: { id?: string; username?: string; name?: string };
      }>('GET', 'users/me', {
        query: new URLSearchParams({ 'user.fields': 'name,username' }),
      });
      const d = res.body.data;
      if (!d?.id || !d.username) {
        throw new XApiError('X did not say which account this token is.', 0);
      }
      return { id: d.id, username: d.username, name: d.name };
    })().catch((err) => {
      me = null;
      throw err;
    });
  }
  return me;
}

/** The account, refused when it is not the one the credential was set up for.
 *  A token that speaks as a different account than expected is the one
 *  mistake a preview must never let through. */
export async function getCheckedAccount(): Promise<Account> {
  const account = await getAccount();
  const { expectedUsername } = loadConfig();
  if (expectedUsername && account.username.toLowerCase() !== expectedUsername) {
    throw new XAccessError(
      `This credential posts as @${account.username}, but the connector is set up for ` +
        `@${expectedUsername}. Nothing was published. Run the setup again logged in as ` +
        `@${expectedUsername}, or change X_USERNAME if the account is meant to change.`,
    );
  }
  return account;
}

// ──────────────────────────────────────────────────────────────────────────────
// Posts
// ──────────────────────────────────────────────────────────────────────────────

export function postUrl(username: string, id: string): string {
  return `https://x.com/${username}/status/${id}`;
}

export interface PostSummary {
  id: string;
  text: string;
  createdAt?: string;
  metrics?: {
    impressions?: number;
    likes?: number;
    reposts?: number;
    replies?: number;
    quotes?: number;
    bookmarks?: number;
  };
  url: string;
}

interface RawPost {
  id: string;
  text: string;
  created_at?: string;
  public_metrics?: {
    impression_count?: number;
    like_count?: number;
    retweet_count?: number;
    reply_count?: number;
    quote_count?: number;
    bookmark_count?: number;
  };
}

/** The account's own recent posts, newest first, without replies or reposts.
 *  X bills every post returned, so the count is the cost. X takes 5-100. */
export async function listPosts(count = 10): Promise<PostSummary[]> {
  const account = await getCheckedAccount();
  const n = Math.min(100, Math.max(5, Math.floor(count)));
  const res = await request<{ data?: RawPost[] }>(
    'GET',
    `users/${encodeURIComponent(account.id)}/tweets`,
    {
      query: new URLSearchParams({
        max_results: String(n),
        exclude: 'replies,retweets',
        'tweet.fields': 'created_at,public_metrics',
      }),
    },
  );
  return (res.body.data ?? []).slice(0, count).map((p) => ({
    id: p.id,
    text: p.text,
    createdAt: p.created_at,
    metrics: p.public_metrics
      ? {
          impressions: p.public_metrics.impression_count,
          likes: p.public_metrics.like_count,
          reposts: p.public_metrics.retweet_count,
          replies: p.public_metrics.reply_count,
          quotes: p.public_metrics.quote_count,
          bookmarks: p.public_metrics.bookmark_count,
        }
      : undefined,
    url: postUrl(account.username, p.id),
  }));
}

/** Publish a post as the account. Returns the new post's id. Called only by
 *  the confirmed branch of x_post. */
export async function createPost(text: string): Promise<string> {
  const res = await request<{ data?: { id?: string } }>('POST', 'tweets', {
    body: { text },
  });
  const id = res.body.data?.id;
  if (!id) {
    throw new XApiError(
      'X accepted the post but returned no id. Check the account before retrying, so it ' +
        'is not published (and billed) twice.',
      res.status,
    );
  }
  return id;
}

// ──────────────────────────────────────────────────────────────────────────────
// Local audit log
// ──────────────────────────────────────────────────────────────────────────────

export const DEFAULT_LOG_DIR = `${homedir()}/.local/state/pappcorn/x-mcp`;

function logDir(): string {
  return envPath(process.env.X_MCP_LOG_DIR) || DEFAULT_LOG_DIR;
}

/** Append-only local record of everything published, so "what did the
 *  assistant post, and when?" always has an answer. Best-effort: a logging
 *  failure never fails the publish, but it is reported to the caller. Never
 *  leaves the machine. */
export function logAction(entry: {
  action: 'post';
  account: string;
  id: string;
  url: string;
  text: string;
  priceUsd: number;
}): { logged: boolean; path: string; error?: string } {
  const dir = logDir();
  const path = `${dir}/actions.jsonl`;
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      path,
      `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`,
      { mode: 0o600 },
    );
    return { logged: true, path };
  } catch (err) {
    return {
      logged: false,
      path,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// Test seam only — no production caller.
export function resetAccountCache(): void {
  me = null;
}
