// Menu loading and pricing: services (with variants), bundles, specials and membership discounts.
import { DAY_NAMES, HttpError, dayKey, fmtDate, roundUp } from './util.js';

/** Everything a customer can buy. `all` includes inactive rows (owner view). */
export function loadMenu(db, userId, { all = false } = {}) {
  const act = all ? '' : 'AND active = 1';
  const categories = db.prepare('SELECT * FROM categories WHERE user_id = ? ORDER BY position, name COLLATE NOCASE').all(userId);
  const services = db.prepare(`SELECT * FROM services WHERE user_id = ? ${act} ORDER BY name COLLATE NOCASE`).all(userId);
  const variants = db.prepare('SELECT v.* FROM service_variants v JOIN services s ON s.id = v.service_id WHERE s.user_id = ? ORDER BY v.position, v.id').all(userId);
  for (const s of services) { s.active = !!s.active; s.variants = variants.filter((v) => v.service_id === s.id); }
  const items = db.prepare('SELECT bi.* FROM bundle_items bi JOIN bundles b ON b.id = bi.bundle_id WHERE b.user_id = ?').all(userId);
  const bundles = db.prepare(`SELECT * FROM bundles WHERE user_id = ? ${act} ORDER BY name COLLATE NOCASE`).all(userId)
    .map((b) => ({ ...b, active: !!b.active, service_ids: items.filter((i) => i.bundle_id === b.id).map((i) => i.service_id) }));
  const specials = db.prepare(`SELECT * FROM specials WHERE user_id = ? ${act} ORDER BY id`).all(userId).map((x) => ({ ...x, active: !!x.active, members_only: !!x.members_only }));
  const plans = db.prepare(`SELECT * FROM membership_plans WHERE user_id = ? ${act} ORDER BY price_cents`).all(userId).map((p) => ({ ...p, active: !!p.active }));
  return { categories, services, bundles, specials, plans };
}

export function findMember(db, userId, phone) {
  const d = String(phone || '').replace(/\D/g, '').slice(-8);
  if (d.length < 8) return null;
  return db.prepare(`SELECT m.*, p.name AS plan_name, p.discount_pct FROM members m JOIN membership_plans p ON p.id = m.plan_id
    WHERE m.user_id = ? AND m.active = 1 AND p.active = 1`).all(userId).find((m) => m.phone.replace(/\D/g, '').slice(-8) === d) || null;
}

/** Is this special running on `date`? (dates inclusive, weekdays like "tue,wed", empty = every day) */
export function specialRuns(sp, date) {
  if (!sp.active) return false;
  if (sp.starts_on && date < sp.starts_on) return false;
  if (sp.ends_on && date > sp.ends_on) return false;
  if (sp.weekdays && !sp.weekdays.split(',').map((x) => x.trim()).includes(dayKey(date))) return false;
  return true;
}
const specialHits = (sp, line) => (line.kind === 'bundle'
  ? sp.applies_to === 'bundle' && (!sp.target_id || sp.target_id === line.ref_id)
  : sp.applies_to === 'all' || (sp.applies_to === 'service' && sp.target_id === line.ref_id) || (sp.applies_to === 'category' && sp.target_id === line.category_id));
const saving = (sp, price) => Math.min(price, sp.kind === 'percent' ? Math.round((price * sp.value) / 100) : sp.value);

/**
 * Turn [{type:'service'|'bundle', id, variant_id?}] into priced lines.
 * Rules: one best discount per line (specials and membership do not stack); membership applies to
 * single services only (bundles are already a deal); specials are judged on the APPOINTMENT date.
 */
export function priceItems(menu, rawItems, { date, member = null } = {}) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw new HttpError(400, 'Choose at least one service.');
  if (rawItems.length > 8) throw new HttpError(400, 'Too many services in one booking.');
  const seen = new Set();
  const lines = [];
  for (const it of rawItems) {
    const type = it.type === 'bundle' ? 'bundle' : 'service';
    const key = `${type}:${it.id}:${it.variant_id || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (type === 'bundle') {
      const b = menu.bundles.find((x) => x.id === Number(it.id) && x.active);
      if (!b) throw new HttpError(400, 'That bundle is not available.');
      lines.push({ kind: 'bundle', ref_id: b.id, name: b.name, variant_name: '', duration_min: b.duration_min, list_price_cents: b.price_cents, service_ids: b.service_ids, category_id: null });
    } else {
      const s = menu.services.find((x) => x.id === Number(it.id) && x.active);
      if (!s) throw new HttpError(400, 'That service is not available.');
      let v = null;
      if (s.variants.length) {
        v = s.variants.find((x) => x.id === Number(it.variant_id));
        if (!v) throw new HttpError(400, `Please choose an option for ${s.name}.`);
      }
      lines.push({ kind: 'service', ref_id: s.id, name: s.name, variant_name: v?.name || '', duration_min: v?.duration_min ?? s.duration_min, list_price_cents: v?.price_cents ?? s.price_cents, service_ids: [s.id], category_id: s.category_id });
    }
  }
  const specials = date ? menu.specials.filter((sp) => specialRuns(sp, date) && (!sp.members_only || member)) : [];
  let list = 0, total = 0, minutes = 0;
  for (const line of lines) {
    let best = { amount: 0, note: '' };
    for (const sp of specials) if (specialHits(sp, line)) { const a = saving(sp, line.list_price_cents); if (a > best.amount) best = { amount: a, note: sp.name }; }
    if (member && line.kind === 'service' && member.discount_pct) { const a = Math.round((line.list_price_cents * member.discount_pct) / 100); if (a > best.amount) best = { amount: a, note: `${member.plan_name} member` }; }
    line.discount_cents = best.amount; line.note = best.note; line.price_cents = line.list_price_cents - best.amount;
    list += line.list_price_cents; total += line.price_cents; minutes += line.duration_min;
  }
  return {
    lines, list_cents: list, total_cents: total, discount_cents: list - total, duration_min: roundUp(minutes, 15),
    service_ids: [...new Set(lines.flatMap((l) => l.service_ids))],
    discount_note: [...new Set(lines.map((l) => l.note).filter(Boolean))].join(', '),
    member_id: member?.id ?? null,
  };
}

/** "from $65" style summary for a service. */
export function priceRange(s) {
  const prices = s.variants.length ? s.variants.map((v) => v.price_cents) : [s.price_cents];
  const lo = Math.min(...prices), hi = Math.max(...prices);
  return { lo, hi, varies: lo !== hi };
}
export function durationRange(s) {
  const d = s.variants.length ? s.variants.map((v) => v.duration_min) : [s.duration_min];
  return { lo: Math.min(...d), hi: Math.max(...d) };
}

/** Human text for a special: "Tuesday Wax Day — 15% off Waxing on Tue until 1 Mar (members only)". */
export function describeSpecial(menu, sp, money) {
  const off = sp.kind === 'percent' ? `${sp.value}% off` : `${money(sp.value)} off`;
  const target = sp.applies_to === 'all' ? 'everything'
    : sp.applies_to === 'category' ? menu.categories.find((c) => c.id === sp.target_id)?.name
    : sp.applies_to === 'service' ? menu.services.find((x) => x.id === sp.target_id)?.name
    : (menu.bundles.find((x) => x.id === sp.target_id)?.name || 'bundles');
  const days = sp.weekdays ? ` on ${sp.weekdays.split(',').map((d) => DAY_NAMES[d.trim()]?.slice(0, 3)).filter(Boolean).join('/')}` : '';
  const until = sp.ends_on ? ` until ${fmtDate(sp.ends_on)}` : '';
  return `${off} ${target || ''}${days}${until}${sp.members_only ? ' (members only)' : ''}`.replace(/\s+/g, ' ').trim();
}
export const bundleSavings = (menu, b) => {
  try {
    const sum = priceItems(menu, b.service_ids.map((id) => ({ type: 'service', id, variant_id: menu.services.find((x) => x.id === id)?.variants[0]?.id }))).list_cents;
    return Math.max(0, sum - b.price_cents);
  } catch { return 0; }
};
