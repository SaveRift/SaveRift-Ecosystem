import assert from 'node:assert/strict';
import { readPublicUpdates, formatUpdate } from './public-updates.mjs';
import { relayUpdates } from './relay.mjs';

const products = ['saverift', 'mobile', 'rifts', 'vice'];
const fixtures = products.map((product, index) => ({
  id: `public-update-${index}`, product, date: '2026-11-30', title: 'Fixture release',
  changes: [{ type: 'fix', text: 'Fixed a display issue.' }, { type: 'feature', text: 'Added an editing option.' }],
}));
const feed = { schema: 1, releases: fixtures };
const releases = readPublicUpdates(feed);
for (const bad of [
  { ...feed, internalHistory: ['Private information'] },
  { schema: 1, releases: [fixtures[0], fixtures[0]] },
  { schema: 1, releases: [{ ...fixtures[0], product: 'internal' }] },
  { schema: 1, releases: [{ ...fixtures[0], changes: [{ type: 'fix', text: 'https://private.example' }] }] },
  { schema: 1, releases: [{ ...fixtures[0], unpublishedNotes: 'Private information' }] },
]) assert.throws(() => readPublicUpdates(bad), /Invalid public update/);

const payload = formatUpdate(releases[0]);
assert.deepEqual(payload.allowed_mentions, { parse: [] });
assert.equal(payload.flags, 4096);
assert.match(payload.embeds[0].description, /\*\*Added\*\*[\s\S]*\*\*Fixed\*\*/);
const webhooks = Object.fromEntries(products.map(product => [product, { channelId: product }]));
const sent = [];
const ledger = { entries: {}, async save(entries) { this.entries = structuredClone(entries); } };
const post = async (route, body) => {
  assert.equal(Object.values(ledger.entries).some(entry => entry.state === 'pending' && entry.channelId === route.channelId), true);
  sent.push([route.channelId, body]);
  return { messageId: String(sent.length) };
};
const quiet = () => {};
assert.equal((await relayUpdates(releases, ledger, webhooks, post, quiet)).published, 4);
assert.deepEqual(sent.map(([product]) => product), products);
assert.equal((await relayUpdates(releases, ledger, webhooks, post, quiet)).published, 0);
assert.equal(sent.length, 4);

const first = [{ ...releases[0], id: 'uncertain-send' }];
const rejected = [{ ...releases[0], id: 'rejected-send' }];
assert.equal((await relayUpdates(first, ledger, webhooks, async () => { throw Error('uncertain'); }, quiet)).needsAttention, 1);
assert.equal(ledger.entries['uncertain-send'].state, 'pending');
assert.equal((await relayUpdates(first, ledger, webhooks, post, quiet)).published, 0);
assert.equal((await relayUpdates(rejected, ledger, webhooks, async () => ({ rejected: 429 }), quiet)).needsAttention, 1);
assert.equal(Object.hasOwn(ledger.entries, 'rejected-send'), false);
assert.equal((await relayUpdates(rejected, ledger, webhooks, post, quiet)).published, 1);
console.log('Passed public-feed validation, all product routes, safe formatting, and retry/deduplication checks.');
