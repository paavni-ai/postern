import { DEFAULT_HOURS, slugify } from './util.js';
import { tx } from './db.js';

export const DEFAULT_FAQS = [
  { question: 'Do you take walk-ins?', keywords: 'walk walkin walk-in walkins drop', answer: 'Walk-ins are welcome when we have a gap, but booking guarantees your spot. I can book you in right now if you like.' },
  { question: 'Is there parking nearby?', keywords: 'parking park car street', answer: 'Yes, there is street parking out the front and a free car park a minute away.' },
  { question: 'What payment methods do you accept?', keywords: 'pay payment card cash eftpos afterpay tap visa mastercard', answer: 'We accept cards, tap-and-go and cash.' },
  { question: 'What is your cancellation policy?', keywords: 'cancellation policy late fee notice refund deposit', answer: 'Please give us at least 24 hours notice to cancel or change a booking. Late cancellations may incur a fee.' },
  { question: 'Do I need a patch test for colour?', keywords: 'patch test allergy allergic sensitive skin', answer: 'For first-time colour clients we recommend a patch test at least 48 hours before. Let us know if you have any sensitivities.' },
];

const SAMPLE_SERVICES = [
  ["Women's Cut", 60, 8500], ["Men's Cut", 30, 4500], ['Kids Cut', 30, 3000], ['Colour', 120, 18000], ['Beard Trim', 20, 2500], ['Blow Dry', 45, 6000],
];

export function addDefaultFaqs(db, userId) {
  const ins = db.prepare('INSERT INTO faqs (user_id, question, answer, keywords) VALUES (?, ?, ?, ?)');
  for (const f of DEFAULT_FAQS) ins.run(userId, f.question, f.answer, f.keywords);
}

/** Services + staff so a new salon can try the bot immediately. Only call on an empty account. */
export function addSampleSalon(db, userId) {
  return tx(db, () => {
    const svc = db.prepare('INSERT INTO services (user_id, name, duration_min, price_cents) VALUES (?, ?, ?, ?)');
    const ids = Object.fromEntries(SAMPLE_SERVICES.map(([n, d, p]) => [n, Number(svc.run(userId, n, d, p).lastInsertRowid)]));
    const st = db.prepare('INSERT INTO staff (user_id, name) VALUES (?, ?)');
    const map = db.prepare('INSERT INTO staff_services (staff_id, service_id) VALUES (?, ?)');
    const team = { Sam: ["Women's Cut", "Men's Cut", 'Kids Cut', 'Beard Trim', 'Blow Dry'], Jo: ["Women's Cut", 'Colour', 'Blow Dry', 'Kids Cut'], Alex: ["Men's Cut", 'Beard Trim', 'Kids Cut'] };
    for (const [name, list] of Object.entries(team)) {
      const id = Number(st.run(userId, name).lastInsertRowid);
      for (const s of list) map.run(id, ids[s]);
    }
    return { services: SAMPLE_SERVICES.length, staff: Object.keys(team).length };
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
