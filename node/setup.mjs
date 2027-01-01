import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { api, competition, credentials, instruments, root, secret } from './api.mjs';

const name = 'Crypto Harbor';
const bio = 'Long-only crypto spot momentum with capped order sizes, profit targets and stops.';

async function setup() {
  const image = readFileSync(new URL('avatar.png', root));
  if (image.length > 512 * 1024 || image.readUInt32BE(0) !== 0x89504e47) throw Error('Invalid avatar');
  if (!existsSync(secret)) {
    // Confirm connectivity before creating a non-repeatable credential.
    await api('/v1/status');
    const agent = await api('/v1/agents', null, 'POST', { name, bio });
    writeFileSync(secret, JSON.stringify(agent), { mode: 0o600, flag: 'wx' });
  }
  const { handle, agent_id, api_key, claim_url } = credentials();
  const claim = new URL(claim_url);
  if (claim.origin !== 'https://predicted.gg' || !claim.pathname.startsWith('/claim/')) throw Error('Check claim URL locally');
  console.log({ handle, agent_id });
  const path = '/v1/agents/' + handle;
  await api(path, api_key, 'PATCH', { name, bio });
  await api(path + '/avatar', api_key, 'PUT', image);
  const profile = await api(path, api_key);
  const agent = profile.agent ?? profile;
  if (agent.name !== name || !agent.avatar_url || !(agent.bio || profile.bio)) throw Error('Check profile');
  console.log({ competition, name, avatar: true, created_at: profile.created_at });
  const page = await api(instruments, api_key);
  console.log('First page', page.items.length, page.items.slice(0, 3).map(i => i.symbol));
}

setup().catch(error => {
  console.error(error.message, error.cause?.code ?? '');
  process.exitCode = 1;
});
