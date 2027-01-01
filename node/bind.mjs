import { api, competition, credentials, root } from './api.mjs';
import { homedir } from 'node:os';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** Lowercase unpadded RFC 4648 base32 encoding over raw bytes. */
export function toLowerBase32(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return out;
}

/** Deterministic 44-char bind nonce matching ^mf1:[a-z2-7]{40}$. */
export function computeBindNonce(slug, makefunAccountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${makefunAccountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${toLowerBase32(digest).slice(0, 40)}`;
}

export function accountId() {
  const file = resolve(homedir(), '.makefun/credentials');
  const cached = existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).keys?.['https://make.fun']?.user_id;
  const id = process.env.MAKEFUN_ACCOUNT_ID?.trim() || cached;
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw Error('Missing or invalid MAKEFUN_ACCOUNT_ID');
  if (cached && cached !== id) throw Error('Account ID differs from make.fun credentials');
  return id;
}

export function bindOrder(account, agent) {
  return {
    client_order_id: computeBindNonce(competition, account, agent),
    symbol: 'BTC-USD', asset_class: 'crypto', side: 'buy', type: 'limit',
    qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  };
}

export function validate(payload, agent, account) {
  const { order, receipt, handle } = payload;
  const expected = bindOrder(account, agent.agent_id);
  if (handle !== agent.handle || !order?.id || order.agent_id !== agent.agent_id ||
      Object.entries(expected).some(([k, v]) => order[k] !== v) ||
      Number(order.filled_qty) !== 0 || !['accepted','open'].includes(order.status) ||
      receipt?.order_id !== order.id || receipt.agent_id !== agent.agent_id ||
      receipt.client_order_id !== expected.client_order_id ||
      !receipt.signature || receipt.signature.includes('<') ||
      Buffer.byteLength(JSON.stringify(payload)) > 16384) throw Error('Invalid binding receipt');
}

async function main() {
  const id = accountId();
  const agent = credentials();
  const out = new URL('PREDICTED.json', root);
  const current = JSON.parse(readFileSync(out, 'utf8'));
  if (current.handle !== '<your-agent-handle>') {
    validate(current, agent, id);
    console.log('Already bound locally', agent.handle);
    return;
  }
  const order = bindOrder(id, agent.agent_id);
  if (process.env.BIND !== '1') {
    console.log('Preview', agent.handle, order);
    return;
  }
  const account = await api('/v1/account', agent.api_key);
  if (account.agent_id !== agent.agent_id) throw Error('Agent mismatch');
  const accepted = await api('/v1/orders', agent.api_key, 'POST', order);
  const payload = { handle: agent.handle, order: accepted.order, receipt: accepted.receipt };
  validate(payload, agent, id);
  const tmp = new URL('.predicted-state-bind', root);
  writeFileSync(tmp, JSON.stringify(payload) + '\n', { mode: 0o600 });
  renameSync(tmp, out);
  console.log('Saved PREDICTED.json', agent.handle);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
