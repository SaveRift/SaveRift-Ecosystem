import { pathToFileURL } from 'node:url';
import { feedUrl, formatUpdate, readPublicUpdates } from './public-updates.mjs';

const guildId = '1577162140110823658';
const deliveryBranch = 'codex/sites-update-delivery';
const ledgerPath = 'https://api.github.com/repos/SaveRift/SaveRift-Ecosystem/contents/sites-update-delivery.json';
const routes = {
  saverift: { channelId: '1577164341810045013', secret: 'DISCORD_ANNOUNCEMENTS_WEBHOOK' },
  mobile: { channelId: '1577181777024393268', secret: 'DISCORD_MOBILE_UPDATES_WEBHOOK' },
  rifts: { channelId: '1577181787933638697', secret: 'DISCORD_RIFTS_UPDATES_WEBHOOK' },
  vice: { channelId: '1577181806900420650', secret: 'DISCORD_VICE_UPDATES_WEBHOOK' },
};

async function request(url, context, options = {}) {
  try {
    return await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error(`${context} did not return a response.`);
  }
}

function parseJson(value, context) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${context} returned invalid JSON.`);
  }
}

async function loadFeed() {
  const response = await request(feedUrl, 'Sites feed', { headers: { 'Cache-Control': 'no-cache' } });
  if (!response.ok || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error(`Sites did not serve a JSON update feed (HTTP ${response.status}).`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Sites update feed is too large.');
    chunks.push(chunk);
  }
  return readPublicUpdates(parseJson(Buffer.concat(chunks).toString('utf8'), 'Sites feed'));
}

async function verifiedWebhooks(env) {
  const entries = await Promise.all(Object.entries(routes).map(async ([product, route]) => {
    const url = env[route.secret];
    if (!/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(url ?? '')) {
      throw new Error(`Missing or invalid ${product} webhook credential.`);
    }
    const response = await request(url, `${product} webhook check`);
    if (!response.ok) throw new Error(`Discord rejected the ${product} webhook check (HTTP ${response.status}).`);
    const webhook = parseJson(await response.text(), `${product} webhook check`);
    if (webhook.guild_id !== guildId || webhook.channel_id !== route.channelId || webhook.type !== 1) {
      throw new Error(`The ${product} webhook points to a different Discord channel.`);
    }
    return [product, { ...route, url: `${url}?wait=true` }];
  }));
  return Object.fromEntries(entries);
}

async function openLedger(token) {
  if (!token) throw new Error('Missing GitHub workflow token.');
  const headers = {
    Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
  };
  const response = await request(`${ledgerPath}?ref=${encodeURIComponent(deliveryBranch)}`, 'Delivery ledger read', { headers });
  if (!response.ok) throw new Error(`Cannot read the delivery ledger (HTTP ${response.status}).`);
  const file = parseJson(await response.text(), 'Delivery ledger read');
  const ledger = parseJson(Buffer.from(file.content, 'base64').toString('utf8'), 'Delivery ledger');
  if (ledger.schema !== 1 || !ledger.entries || Array.isArray(ledger.entries) || typeof ledger.entries !== 'object') {
    throw new Error('Invalid delivery ledger.');
  }
  let sha = file.sha;
  return {
    entries: ledger.entries,
    async save(entries) {
      const content = Buffer.from(JSON.stringify({ schema: 1, entries }, null, 2) + '\n').toString('base64');
      const saved = await request(ledgerPath, 'Delivery ledger update', {
        method: 'PUT', headers, body: JSON.stringify({ branch: deliveryBranch, message: 'Record Discord update delivery', content, sha }),
      });
      if (!saved.ok) throw new Error(`Cannot update the delivery ledger (HTTP ${saved.status}).`);
      sha = parseJson(await saved.text(), 'Delivery ledger update').content.sha;
    },
  };
}

async function postUpdate(webhook, payload) {
  const response = await request(webhook.url, 'Discord message delivery', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  if (!response.ok) {
    // Discord did not accept a 4xx request. A timeout or server error can leave delivery uncertain.
    if (response.status >= 400 && response.status < 500 && response.status !== 408) return { rejected: response.status };
    throw new Error('Discord message outcome is uncertain.');
  }
  const message = await response.json();
  if (!/^\d+$/.test(message.id ?? '') || message.channel_id !== webhook.channelId) {
    throw new Error('Discord did not return a matching message receipt.');
  }
  return { messageId: message.id };
}

export async function relayUpdates(releases, ledger, webhooks, post, log = console.log) {
  const entries = { ...ledger.entries };
  let published = 0;
  let needsAttention = 0;
  for (const release of releases) {
    if (Object.hasOwn(entries, release.id)) {
      if (entries[release.id].state !== 'posted') {
        needsAttention++;
        log(`${release.id} has an unresolved delivery. Check Discord before retrying.`);
      }
      continue;
    }
    const webhook = webhooks[release.product];
    entries[release.id] = { state: 'pending', product: release.product, channelId: webhook.channelId };
    // Record the attempt before the external write so reruns cannot silently duplicate it.
    await ledger.save(entries);
    let result;
    try {
      result = await post(webhook, formatUpdate(release));
    } catch {
      needsAttention++;
      log(`${release.id} may have reached Discord. Its pending entry prevents an automatic resend.`);
      continue;
    }
    if (result.rejected) {
      delete entries[release.id];
      await ledger.save(entries);
      needsAttention++;
      log(`Discord declined ${release.id} (HTTP ${result.rejected}). It can retry on the next run.`);
      continue;
    }
    entries[release.id] = { ...entries[release.id], state: 'posted', messageId: result.messageId };
    await ledger.save(entries);
    published++;
    log(`Posted ${release.id} as Discord message ${result.messageId}.`);
  }
  return { published, needsAttention };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const mode = process.argv[2];
    if (mode !== 'check' && mode !== 'deliver') throw new Error('Expected check or deliver mode.');
    const [releases, webhooks] = await Promise.all([loadFeed(), verifiedWebhooks(process.env)]);
    console.log(`Read ${releases.length} approved public update(s) and verified the four Discord destinations.`);
    if (mode === 'deliver') {
      const ledger = await openLedger(process.env.GITHUB_TOKEN);
      const result = await relayUpdates(releases, ledger, webhooks, postUpdate);
      console.log(`Published ${result.published} update(s).`);
      if (result.needsAttention) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
