// Configuration: which Siigo account this connector speaks for, and in which
// environment it believes it is. process.env and one optional credential file,
// nothing else.
//
// ── WHY THE ENVIRONMENT IS DECLARED ─────────────────────────────────────────
// Siigo does not separate sandbox and production by host: everything goes to
// https://api.siigo.com, and the credential alone decides whether a write
// lands in Siigo's shared test company or in a real company's books (and, for
// electronic documents, at the DIAN). No URL gives it away. So the person
// configuring the connector must say which one they mean, and the connector
// refuses to run when the credential says otherwise:
//
//   · Siigo gives every integrator the same sandbox API user,
//     sandbox@siigoapi.com. A credential with that user is the sandbox.
//   · Any other user is a real company: production.
//
// There is no default. A missing or misspelled environment is an error.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Environment = 'sandbox' | 'production';

/** The API user Siigo hands to everyone who asks for API access. Not a secret:
 *  it is the same for every integrator, and it is how the sandbox is told
 *  apart from a real company. */
export const SANDBOX_USERNAME = 'sandbox@siigoapi.com';

/** Siigo's published request limits per company: 100 a minute in production,
 *  10 a minute in the sandbox. Going over returns 429. */
export const DEFAULT_RATE_PER_MINUTE: Record<Environment, number> = {
  production: 100,
  sandbox: 10,
};

export class SiigoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SiigoConfigError';
  }
}

export interface SiigoConfig {
  environment: Environment;
  username: string;
  accessKey: string;
  /** Where the credential came from, for whoami. Never the value. */
  source: string;
  /** Requests per minute the client allows itself. */
  ratePerMinute: number;
  /** Local state: the ledger of documents this connector created. */
  stateDir: string;
  /** Pages of recent documents scanned in Siigo for a duplicate. */
  duplicateScanPages: number;
}

/** Env vars the plugin passes are empty strings when the user left a field
 *  blank; treat those as unset. */
function env(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? undefined : v.trim();
}

export function credentialPath(): string {
  return (
    env('SIIGO_MCP_CREDENTIALS') ??
    join(homedir(), '.config', 'pappcorn', 'siigo-mcp', 'credentials.json')
  );
}

export function parseEnvironment(value: unknown, where: string): Environment {
  if (value === 'sandbox' || value === 'production') return value;
  throw new SiigoConfigError(
    `${where} must be exactly "sandbox" or "production" (got ${
      value === undefined ? 'nothing' : JSON.stringify(value)
    }). Siigo uses the same address for both, so the connector does not guess.`,
  );
}

interface CredentialFile {
  username?: unknown;
  access_key?: unknown;
  environment?: unknown;
}

function readCredentialFile(path: string): CredentialFile | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new SiigoConfigError(
      `Could not read the credential file ${path}: ${(err as Error).message}`,
    );
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null) throw new Error();
    return parsed as CredentialFile;
  } catch {
    // Never echo the file: it holds the access key.
    throw new SiigoConfigError(
      `The credential file ${path} is not valid JSON.`,
    );
  }
}

/** The environment guard on its own, so it can be tested without a file. */
export function checkEnvironment(
  environment: Environment,
  username: string,
): void {
  const isSandboxUser = username.trim().toLowerCase() === SANDBOX_USERNAME;
  if (environment === 'sandbox' && !isSandboxUser) {
    throw new SiigoConfigError(
      `The environment is declared as sandbox, but the credential's API user is not ` +
        `Siigo's sandbox user (${SANDBOX_USERNAME}). That credential belongs to a real ` +
        'company: writing with it would land in real books. Nothing was sent. Fix the ' +
        'environment or the credential.',
    );
  }
  if (environment === 'production' && isSandboxUser) {
    throw new SiigoConfigError(
      `The environment is declared as production, but the credential is Siigo's shared ` +
        `sandbox (${SANDBOX_USERNAME}). Nothing was sent. Fix the environment or the credential.`,
    );
  }
}

/** Who and where, without the access key: enough to open the local ledger.
 *  The CLI's `ledger` commands use it, so a person whose key lives in the
 *  plugin's keychain can still settle an attempt from their own shell. */
export function loadIdentity(overrides: {
  environment?: string;
  username?: string;
}): { environment: Environment; username: string; stateDir: string } {
  const path = credentialPath();
  const file = readCredentialFile(path);
  const username =
    overrides.username ??
    env('SIIGO_USERNAME') ??
    (typeof file?.username === 'string' ? file.username : undefined);
  if (!username)
    throw new SiigoConfigError(
      'Say which account: --username <API user> (or SIIGO_USERNAME, or the credential file).',
    );
  const environment = parseEnvironment(
    overrides.environment ?? env('SIIGO_ENVIRONMENT') ?? file?.environment,
    overrides.environment !== undefined
      ? '--environment'
      : env('SIIGO_ENVIRONMENT')
        ? 'SIIGO_ENVIRONMENT'
        : `"environment" in ${path}`,
  );
  checkEnvironment(environment, username);
  return {
    environment,
    username: username.trim(),
    stateDir:
      env('SIIGO_MCP_STATE_DIR') ??
      join(homedir(), '.local', 'state', 'pappcorn', 'siigo-mcp'),
  };
}

let cached: SiigoConfig | null = null;

/** Load and check the configuration. Environment variables win over the
 *  credential file, field by field. Throws SiigoConfigError, whose messages
 *  never contain the access key. */
export function loadConfig(): SiigoConfig {
  if (cached) return cached;
  const path = credentialPath();
  const file = readCredentialFile(path);

  const envUser = env('SIIGO_USERNAME');
  const envKey = env('SIIGO_ACCESS_KEY');
  const username =
    envUser ?? (typeof file?.username === 'string' ? file.username : undefined);
  const accessKey =
    envKey ??
    (typeof file?.access_key === 'string' ? file.access_key : undefined);
  if (!username || !accessKey) {
    throw new SiigoConfigError(
      'No Siigo credential. Set SIIGO_USERNAME and SIIGO_ACCESS_KEY (the plugin asks for ' +
        `them at install), or write ${path} with {"username", "access_key", "environment"}. ` +
        'See docs/setup-siigo.md.',
    );
  }

  const envEnvironment = env('SIIGO_ENVIRONMENT');
  const environment = parseEnvironment(
    envEnvironment ?? file?.environment,
    envEnvironment ? 'SIIGO_ENVIRONMENT' : `"environment" in ${path}`,
  );
  checkEnvironment(environment, username);

  const rate = Number(env('SIIGO_MCP_RATE_PER_MINUTE'));
  const pages = Number(env('SIIGO_MCP_DUPLICATE_SCAN_PAGES'));
  cached = {
    environment,
    username: username.trim(),
    accessKey,
    source:
      envUser && envKey
        ? 'environment (SIIGO_USERNAME / SIIGO_ACCESS_KEY)'
        : `credential file ${path}`,
    ratePerMinute:
      Number.isFinite(rate) && rate > 0
        ? Math.min(rate, DEFAULT_RATE_PER_MINUTE[environment])
        : DEFAULT_RATE_PER_MINUTE[environment],
    stateDir:
      env('SIIGO_MCP_STATE_DIR') ??
      join(homedir(), '.local', 'state', 'pappcorn', 'siigo-mcp'),
    duplicateScanPages:
      Number.isInteger(pages) && pages >= 0 ? Math.min(pages, 20) : 3,
  };
  return cached;
}

// Test seam only.
export function resetConfigCache(): void {
  cached = null;
}
