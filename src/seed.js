import { DEFAULT_HOURS, slugify } from './util.js';
import { tx } from './db.js';

export const DEFAULT_FAQS = [
  { question: 'Do you take walk-ins?', keywords: 'walk walkin walk-in walkins drop', answer: 'Walk-ins are welcome when we have a gap, but booking guarantees your spot. I can book you in right now if you like.' },
  { question: 'Is there parking nearby?', keywords: 'parking park car street', answer: 'Yes, there is street parking out the front and a free car park a minute away.' },
  { question: 'What payment methods do you accept?', keywords: 'pay payment card cash eftpos afterpay tap visa mastercard', answer: 'We accept cards, tap-and-go and cash.' },
  { question: 'What is your cancellation policy?', keywords: 'cancellation policy late fee notice refund deposit', answer: 'Please give us at least 24 hours notice to cancel or change a booking. Late cancellations may incur a fee.' },
  { question: 'Do I need a patch test for colour?', keywords: 'patch test allergy allergic sensitive skin', answer: 'For first-time colour clients we recommend a patch test at least 48 hours before. Let us know if you have any sensitivities.' },
];

// [category, name, minutes, cents, description, variants?[[name, minutes, cents]]]
const SAMPLE_MENU = [
  ['Hair', "Women's Cut", 60, 8500, 'Consultation, wash, cut and finish.', [['Short', 45, 7500], ['Medium', 60, 8500], ['Long', 75, 10500]]],
  ['Hair', "Men's Cut", 30, 4500, 'Clipper or scissor cut with a neat finish.'],
  ['Hair', 'Kids Cut', 30, 3000, 'Under 12s.'],
  ['Hair', 'Blow Dry', 45, 6000, 'Wash and blow dry.', [['Short', 30, 5000], ['Medium', 45, 6000], ['Long', 60, 7500]]],
  ['Hair', 'Hair Spa', 60, 9500, 'Deep conditioning treatment, scalp massage and blow dry.', [['Short', 60, 9500], ['Medium', 75, 11500], ['Long', 90, 14000]]],
  ['Hair', 'Beard Trim', 20, 2500, 'Shape and tidy.'],
  ['Colour', 'Colour', 120, 18000, 'Full colour with toner and blow dry.', [['Short', 105, 16000], ['Medium', 120, 18000], ['Long', 150, 23000]]],
  ['Colour', 'Root Touch-up', 75, 11000, 'Regrowth colour at the roots.'],
  ['Colour', 'Balayage', 180, 28000, 'Hand-painted highlights.', [['Short', 150, 25000], ['Medium', 165, 28000], ['Long', 180, 34000]]],
  ['Waxing', 'Arms Wax', 30, 2500, 'Full or half arms.'],
  ['Waxing', 'Legs Wax', 45, 5500, 'Full legs.'],
  ['Waxing', 'Underarm Wax', 15, 2000, ''],
  ['Waxing', 'Brazilian Wax', 30, 6500, ''],
  ['Waxing', 'Eyebrow Wax', 15, 2000, ''],
  ['Brows & Lashes', 'Brow Shape & Tint', 30, 4500, ''],
  ['Brows & Lashes', 'Lash Lift', 60, 9000, ''],
  ['Nails', 'Manicure', 45, 4500, ''],
  ['Nails', 'Pedicure', 60, 6000, ''],
  ['Nails', 'Gel Polish', 45, 5500, 'Long-wear gel colour.'],
  ['Body', 'Relaxation Massage', 60, 11000, '', [['60 minutes', 60, 11000], ['90 minutes', 90, 15500]]],
  ['Body', 'Facial', 60, 9500, 'Cleanse, exfoliate, mask and massage.'],
];
const SAMPLE_BUNDLES = [
  ['Arms, Legs & Underarms Wax', 'Our most popular wax combo.', 8000, ['Arms Wax', 'Legs Wax', 'Underarm Wax']],
  ['Mani & Pedi', 'Manicure and pedicure together.', 9000, ['Manicure', 'Pedicure']],
  ['Cut & Colour', 'A cut with a full colour (medium length rates).', 24500, ['Colour', "Women's Cut"]],
  ['Brow & Lash Refresh', 'Brow shape and tint with a lash lift.', 12000, ['Brow Shape & Tint', 'Lash Lift']],
];
const SAMPLE_TEAM = {
  Sam: { only: ['Hair'], skip: ['Colour'] },
  Jo: { only: ['Hair', 'Colour'], skip: ["Men's Cut", 'Beard Trim'] },
  Alex: { names: ["Men's Cut", 'Beard Trim', 'Kids Cut'] },
  Mia: { only: ['Waxing', 'Brows & Lashes', 'Nails', 'Body'] },
};

export function addDefaultFaqs(db, userId) {
  const ins = db.prepare('INSERT INTO faqs (user_id, question, answer, keywords) VALUES (?, ?, ?, ?)');
  for (const f of DEFAULT_FAQS) ins.run(userId, f.question, f.answer, f.keywords);
}

/** Menu, bundles, specials, membership and team so a new salon can try Posy immediately. Only call on an empty account. */
export function addSampleSalon(db, userId) {
  return tx(db, () => {
    const catIds = {};
    SAMPLE_MENU.forEach(([c]) => { if (!(c in catIds)) catIds[c] = Number(db.prepare('INSERT INTO categories (user_id, name, position) VALUES (?, ?, ?)').run(userId, c, Object.keys(catIds).length).lastInsertRowid); });
    const svc = db.prepare('INSERT INTO services (user_id, category_id, name, description, duration_min, price_cents) VALUES (?, ?, ?, ?, ?, ?)');
    const vr = db.prepare('INSERT INTO service_variants (service_id, name, duration_min, price_cents, position) VALUES (?, ?, ?, ?, ?)');
    const ids = {}, cats = {};
    for (const [c, n, d, p, desc, variants] of SAMPLE_MENU) {
      const id = Number(svc.run(userId, catIds[c], n, desc || '', d, p).lastInsertRowid);
      ids[n] = id; cats[n] = c;
      (variants || []).forEach(([vn, vd, vp], i) => vr.run(id, vn, vd, vp, i));
    }
    const br = db.prepare('INSERT INTO bundles (user_id, name, description, price_cents, duration_min) VALUES (?, ?, ?, ?, ?)');
    const bi = db.prepare('INSERT INTO bundle_items (bundle_id, service_id) VALUES (?, ?)');
    const minutes = (n) => SAMPLE_MENU.find((x) => x[1] === n)[2];
    for (const [name, desc, price, list] of SAMPLE_BUNDLES) {
      const total = Math.ceil(list.reduce((t, n) => t + minutes(n), 0) / 15) * 15;
      const id = Number(br.run(userId, name, desc, price, total).lastInsertRowid);
      list.forEach((n) => bi.run(id, ids[n]));
    }
    const sp = db.prepare('INSERT INTO specials (user_id, name, description, kind, value, applies_to, target_id, weekdays, members_only) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    sp.run(userId, 'Tuesday Wax Day', 'Midweek treat.', 'percent', 15, 'category', catIds.Waxing, 'tue', 0);
    sp.run(userId, 'Member Wednesdays', 'Thanks for being part of the club.', 'percent', 15, 'all', null, 'wed', 1);
    db.prepare('INSERT INTO membership_plans (user_id, name, description, price_cents, discount_pct) VALUES (?, ?, ?, ?, ?)').run(userId, 'Glow Club', 'Ask us in salon to join.', 1900, 10);

    const st = db.prepare('INSERT INTO staff (user_id, name) VALUES (?, ?)');
    const map = db.prepare('INSERT INTO staff_services (staff_id, service_id) VALUES (?, ?)');
    for (const [name, rule] of Object.entries(SAMPLE_TEAM)) {
      const sid = Number(st.run(userId, name).lastInsertRowid);
      const list = Object.keys(ids).filter((n) => (rule.names ? rule.names.includes(n) : rule.only.includes(cats[n]) && !(rule.skip || []).includes(n)));
      for (const n of list) map.run(sid, ids[n]);
    }
    return { services: SAMPLE_MENU.length, bundles: SAMPLE_BUNDLES.length, staff: Object.keys(SAMPLE_TEAM).length };
  });
}

/** Unique, URL-safe slug for a salon. */
export function makeSlug(db, base) {
  const root = slugify(base);
  let slug = root;
  for (let i = 2; db.prepare('SELECT 1 FROM users WHERE slug = ?').get(slug); i++) slug = `${root}-${i}`;
  return slug;
}

export const defaultHoursJson = () => JSON.stringify(DEFAULT_HOURS);
