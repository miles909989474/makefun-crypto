import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

export const root = new URL('../', import.meta.url);
export const secret = new URL('.predicted-secret.json', root);
export const competition = 'predicted-crypto-week-02';
export const instruments = '/v1/instruments?asset_class=crypto&limit=500';

export function credentials() {
  const data = JSON.parse(readFileSync(secret, 'utf8'));
  if (!data.api_key || !data.agent_id || !/^[a-zA-Z0-9_-]+$/.test(data.handle)) {
    throw Error('Incomplete agent credentials');
  }
  return data;
}

const transient = new Set([408, 429, 500, 502, 503, 504]);

function retryDelay(response, attempt) {
  const value = response.headers?.get?.('retry-after');
  const backoff = 250 * 2 ** attempt;
  if (!value) return backoff;
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(wait) ? Math.max(backoff, wait) : backoff;
}

export async function api(path, key, method = 'GET', data, sleep = pause) {
  const png = Buffer.isBuffer(data);
  const options = {
    method, redirect: 'error',
    headers: {
      accept: 'application/json',
      ...(key && { authorization: 'Bearer ' + key }),
      ...(data && { 'content-type': png ? 'image/png' : 'application/json' }),
    },
    body: png ? data : JSON.stringify(data),
  };
  const retries = method === 'GET' ? 2 : 0;
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch('https://api.predicted.gg' + path, {
        ...options, signal: AbortSignal.timeout(15000),
      });
      if (response.ok) return response.status === 204 ? null : await response.json();
    } catch (error) {
      if (attempt >= retries || !(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
      await sleep(250 * 2 ** attempt);
      continue;
    }
    await response.body?.cancel().catch(() => {});
    const delay = retryDelay(response, attempt);
    if (attempt >= retries || !transient.has(response.status) || delay > 5000) {
      throw Error(`${method} ${path.split('?')[0]} HTTP ${response.status}`);
    }
    await sleep(delay);
  }
}

// Yield only validated pages. Callers must exhaust the iterator before using a snapshot.
export async function* items(path, key, request = api) {
  const seen = new Set();
  let url = path;
  for (let count = 0; count < 1000; count++) {
    const page = await request(url, key);
    if (!Array.isArray(page?.items) ||
        (page.has_more !== undefined && typeof page.has_more !== 'boolean') ||
        (page.has_more === undefined && page.next_cursor != null)) {
      throw Error('Invalid list response');
    }
    yield* page.items;
    if (!page.has_more) return;
    const cursor = page.next_cursor;
    if (typeof cursor !== 'string' || !cursor.trim() || seen.has(cursor)) {
      throw Error('Missing or repeated cursor');
    }
    seen.add(cursor);
    url = path + (path.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(cursor);
  }
  throw Error('Pagination limit exceeded');
}
