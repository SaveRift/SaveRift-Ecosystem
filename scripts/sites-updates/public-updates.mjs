export const feedUrl = 'https://saverift.com/updates.json';
export const products = Object.freeze({
  saverift: { name: 'SaveRift', url: 'https://saverift.com/' },
  mobile: { name: 'SaveRift Mobile', url: 'https://saverift.com/' },
  rifts: { name: 'Rifts', url: 'https://github.com/SaveRift/SaveRift-Ecosystem' },
  vice: { name: 'SaveRift: Vice', url: 'https://saverift.com/vice' },
});

const labels = { feature: 'Added', improvement: 'Improved', fix: 'Fixed' };

function hasKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isPublicLine(value, limit) {
  return typeof value === 'string' && value.length > 0 && value.length <= limit && value === value.trim() &&
    !/[\p{Cc}\p{Cf}]/u.test(value) && !/https?:\/\/|discord\.gg\/|<[@#]/i.test(value);
}

function isDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function readPublicUpdates(feed) {
  if (!hasKeys(feed, ['schema', 'releases']) || feed.schema !== 1 ||
      !Array.isArray(feed.releases)) {
    throw new Error('Invalid public updates feed.');
  }
  const seen = new Set();
  for (const [index, release] of feed.releases.entries()) {
    if (!hasKeys(release, ['id', 'product', 'date', 'title', 'changes']) ||
        typeof release.id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,79}$/.test(release.id) ||
        seen.has(release.id) || typeof release.product !== 'string' || !Object.hasOwn(products, release.product) ||
        !isDate(release.date) || !isPublicLine(release.title, 100) ||
        !Array.isArray(release.changes) || release.changes.length < 1 || release.changes.length > 8 ||
        !release.changes.every(change => hasKeys(change, ['type', 'text']) &&
          typeof change.type === 'string' && Object.hasOwn(labels, change.type) && isPublicLine(change.text, 200))) {
      throw new Error(`Invalid public update at entry ${index + 1}.`);
    }
    seen.add(release.id);
  }
  return [...feed.releases].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

export function formatUpdate(release) {
  const { name, url } = products[release.product];
  const escapeMarkdown = value => value.replace(/[\\`*_~|[\]<>]/g, '\\$&');
  const sections = Object.entries(labels).flatMap(([type, label]) => {
    const items = release.changes.filter(change => change.type === type);
    return items.length ? [`**${label}**\n${items.map(({ text }) => `• ${escapeMarkdown(text)}`).join('\n')}`] : [];
  });
  return {
    allowed_mentions: { parse: [] }, flags: 4096,
    embeds: [{
      title: `${name} · ${release.title}`, url, color: 0x5278ee,
      description: sections.join('\n\n'), footer: { text: release.date },
    }],
  };
}
