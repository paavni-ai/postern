// The Postern conversation engine: a small state machine over the NLU in nlu.js.
import {
  detectIntent, isNo, isYes, matchFaq, matchMenu, matchStaff, matchVariant, norm, parseDate, parseName, parsePhone, parseTime,
} from './nlu.js';
import { DAY_NAMES, addDays, fmtDate, fmtMoney, fmtTime, fromMin, normalizePhone } from './util.js';
import { applyPreference, dayWindow, eligibleStaff, freeSlots, isOpenNow, nearest, nextAvailableDays, parseHours, spread } from './availability.js';
import { bookingsOn, cancelBooking, createBooking, findUpcoming, getFaqs, getStaff, quote, staffMapping } from './store.js';
import { bundleSavings, describeSpecial as describeSpecialText, durationRange, loadMenu, priceItems, priceRange } from './pricing.js';

const VOICE = {
  friendly: { ok: 'Lovely!', thanks: "You're very welcome!", bye: 'Have a great day!', done: "You're all booked in", sorry: 'Sorry about that', sparkle: ' ✨', tick: ' ✅' },
  casual: { ok: 'Nice one!', thanks: 'No worries!', bye: 'Catch ya!', done: 'Done and dusted', sorry: 'Ah, sorry', sparkle: '', tick: '' },
  professional: { ok: 'Certainly.', thanks: "You're most welcome.", bye: 'Thank you, goodbye.', done: 'Your appointment is confirmed', sorry: 'My apologies', sparkle: '', tick: '' },
};
const when = (date, today) => { const l = fmtDate(date, today); return l.startsWith('today') || l.startsWith('tomorrow') ? l : `on ${l}`; };
const MENU = ['Book an appointment', 'Prices', 'Deals', 'Leave a message'];
export const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

export function hoursSummary(biz) {
  const h = parseHours(biz.hours);
  const order = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const groups = [];
  for (const d of order) {
    const v = h[d] && h[d].open ? `${fmtTime(h[d].open)}–${fmtTime(h[d].close)}` : null;
    const last = groups[groups.length - 1];
    if (last && last.v === v) last.days.push(d); else groups.push({ v, days: [d] });
  }
  const label = (g) => (g.days.length === 1 ? DAY_NAMES[g.days[0]].slice(0, 3) : `${DAY_NAMES[g.days[0]].slice(0, 3)}–${DAY_NAMES[g.days[g.days.length - 1]].slice(0, 3)}`);
  const open = groups.filter((g) => g.v).map((g) => `${label(g)} ${g.v}`);
  const closed = groups.filter((g) => !g.v).flatMap((g) => g.days).map((d) => DAY_NAMES[d].slice(0, 3));
  if (!open.length) return "I don't have our opening hours set up yet.";
  return `We're open ${open.join(', ')}${closed.length ? ` (closed ${closed.join(' & ')})` : ''}.`;
}

function nextOpening(biz, now) {
  for (let i = 0; i < 8; i++) {
    const date = addDays(now.date, i), w = dayWindow(biz, date);
    if (w && (i > 0 || now.minutes < w.open)) return `${fmtDate(date, now.date)} at ${fmtTime(fromMin(w.open))}`;
  }
  return null;
}

export function greeting(biz, now) {
  const v = VOICE[biz.tone] || VOICE.friendly;
  const base = biz.greeting?.trim()
    || `${biz.tone === 'professional' ? 'Welcome to' : 'Hi! Welcome to'} ${biz.business || 'our salon'}. I'm ${biz.bot_name}, the virtual receptionist — I can book appointments, answer questions or take a message.`;
  const closed = !isOpenNow(biz, now) ? ` We're closed right now, but I can still book you in${v.sparkle}` : '';
  return { text: base + closed, quick: MENU };
}

/**
 * @returns { replies: string[], quick: string[], state, outcome?, customer? }
 * `conv` = { state, customer_name, customer_phone }. Pure aside from DB writes for bookings/callbacks.
 */
export function handleMessage({ db, biz, conv, text, now }) {
  const S = { flow: null, slots: {}, awaiting: null, misses: 0, ...(conv.state || {}) };
  S.slots ||= {};
  const menu = loadMenu(db, biz.id);
  const services = menu.services;
  const allStaff = getStaff(db, biz.id);
  const mapping = staffMapping(db, biz.id);
  const faqs = getFaqs(db, biz.id);
  const V = VOICE[biz.tone] || VOICE.friendly;
  const out = { replies: [], quick: [], outcome: null, customer: {} };
  const say = (t, quick) => { out.replies.push(t); if (quick) out.quick = quick; };
  const cur = (c) => fmtMoney(c, biz.currency);
  const done = () => ({ ...out, state: S });
  text = String(text || '').trim().slice(0, 500);
  const t = norm(text);

  const reset = () => { S.flow = null; S.slots = {}; S.awaiting = null; };

  // ---------- small answers ----------
  const rangeCur = (r) => (r.varies ? `from ${cur(r.lo)}` : cur(r.lo));
  const rangeDur = (r) => (r.lo === r.hi ? dur(r.lo) : `${dur(r.lo)}–${dur(r.hi)}`);
  const svcLine = (sv) => `• ${sv.name} — ${rangeCur(priceRange(sv))} (${rangeDur(durationRange(sv))})`;
  const bundleSaving = (b) => bundleSavings(menu, b);
  const bundleLine = (b) => { const sv = bundleSaving(b); return `• ${b.name} — ${cur(b.price_cents)} (${dur(b.duration_min)})${sv ? `, save ${cur(sv)}` : ''}`; };
  const catServices = (catId) => services.filter((sv) => (sv.category_id ?? null) === catId);
  const menuText = (onlyCat = null) => {
    const blocks = [];
    const cats = onlyCat ? menu.categories.filter((c) => c.id === onlyCat.id) : [...menu.categories, { id: null, name: 'Other' }];
    for (const c of cats) { const list = catServices(c.id); if (list.length) blocks.push(`${c.name}\n${list.map(svcLine).join('\n')}`); }
    if (!onlyCat && menu.bundles.length) blocks.push(`Bundles\n${menu.bundles.map(bundleLine).join('\n')}`);
    return blocks.join('\n\n');
  };
  const describeSpecial = (sp) => `• ${sp.name} — ${describeSpecialText(menu, sp, cur)}${sp.description ? `. ${sp.description}` : ''}`;
  const dealsText = () => {
    const live = menu.specials.filter((sp) => !sp.ends_on || sp.ends_on >= now.date);
    const parts = [];
    if (menu.bundles.length) parts.push(`Bundle deals\n${menu.bundles.map(bundleLine).join('\n')}`);
    if (live.length) parts.push(`Specials\n${live.map(describeSpecial).join('\n')}`);
    if (menu.plans.length) parts.push(`Membership\n${menu.plans.map((p) => `• ${p.name} — ${p.price_cents ? `${cur(p.price_cents)}/month` : 'free'}, ${p.discount_pct}% off services${p.description ? `. ${p.description}` : ''}`).join('\n')}`);
    return parts.join('\n\n');
  };
  const answerPrice = (mm) => {
    const it = mm?.items?.[0];
    if (it?.type === 'bundle') {
      const b = menu.bundles.find((x) => x.id === it.id);
      const names = b.service_ids.map((id) => menu.services.find((x) => x.id === id)?.name).filter(Boolean).join(', ');
      return say(`${b.name} is ${cur(b.price_cents)} and takes about ${dur(b.duration_min)}${names ? ` — it includes ${names}` : ''}${bundleSaving(b) ? `, saving you ${cur(bundleSaving(b))}` : ''}.`);
    }
    if (mm?.items?.length) {
      const lines = mm.items.map((x) => menu.services.find((sv) => sv.id === x.id)).filter(Boolean);
      return say(lines.map((sv) => (sv.variants.length
        ? `${sv.name}:\n${sv.variants.map((v) => `  ${v.name} — ${cur(v.price_cents)} (${dur(v.duration_min)})`).join('\n')}`
        : `${sv.name} is ${cur(sv.price_cents)} and takes about ${dur(sv.duration_min)}.`)).join('\n'));
    }
    if (mm?.category) return say(menuText(mm.category) || "I don't have prices for that yet.");
    say(services.length ? `Here's our menu:\n\n${menuText()}` : "I don't have our price list set up yet — want me to take a message?");
  };
  const answerHours = () => say(`${hoursSummary(biz)} ${isOpenNow(biz, now) ? "We're open right now." : (nextOpening(biz, now) ? `We're closed at the moment — next open ${nextOpening(biz, now)}.` : '')}`.trim());
  const answerLocation = () => say(biz.address ? `We're at ${biz.address}.${biz.phone ? ` You can also call us on ${biz.phone}.` : ''}` : "I don't have our address on hand — want me to take a message so the team can send it?");
  const answerServices = () => say(services.length ? `Here's what we offer:\n\n${menuText()}` : "I don't have our service list set up yet.");
  const answerDeals = () => say(dealsText() || "We don't have any bundles or specials running right now — but I can tell you our prices.", ['Prices', 'Book an appointment']);

  /** Answer any side-question. Returns true if it answered. */
  function sideQuestion() {
    const intent = detectIntent(text);
    const faq = matchFaq(text, faqs);
    if (faq && intent !== 'book') { say(faq.answer); out.outcome ||= 'answered'; return true; }
    if (intent === 'price') { answerPrice(matchMenu(text, menu)); out.outcome ||= 'answered'; return true; }
    if (intent === 'deals') { answerDeals(); out.outcome ||= 'answered'; return true; }
    if (intent === 'hours') { answerHours(); out.outcome ||= 'answered'; return true; }
    if (intent === 'location') { answerLocation(); out.outcome ||= 'answered'; return true; }
    if (intent === 'services') { const mm = matchMenu(text, menu); if (mm.category || mm.items.length) answerPrice(mm); else answerServices(); out.outcome ||= 'answered'; return true; }
    if (intent === 'thanks') { say(V.thanks); return true; }
    return false;
  }

  // ---------- message flow ----------
  function startMessage(prefix) {
    S.flow = 'message'; S.slots = { note: S.slots.note || null }; S.awaiting = null;
    if (prefix) say(prefix);
    return advanceMessage();
  }
  function advanceMessage() {
    const n = conv.customer_name || S.slots.name, p = conv.customer_phone || S.slots.phone;
    if (!n) { S.awaiting = 'name'; say("Happy to pass a message on. What's your name?"); return; }
    if (!p) { S.awaiting = 'phone'; say('Thanks, ' + n.split(' ')[0] + '. What\'s the best phone number to reach you on?'); return; }
    if (!S.slots.note) { S.awaiting = 'note'; say('And what would you like me to tell them?'); return; }
    db.prepare('INSERT INTO callbacks (user_id, conversation_id, name, phone, note) VALUES (?, ?, ?, ?, ?)').run(biz.id, conv.id ?? null, n, p, S.slots.note);
    const nxt = isOpenNow(biz, now) ? 'shortly' : (nextOpening(biz, now) ? `when we're next open \u2014 ${nextOpening(biz, now)}` : 'soon');
    say(`Thanks ${n.split(' ')[0]} — I've passed that on and someone will get back to you ${nxt}.${V.tick}`, ['Book an appointment', 'Opening hours']);
    out.outcome = 'message'; reset();
  }

  // ---------- cancel flow ----------
  function startCancel() {
    S.flow = 'cancel'; S.slots = {}; S.awaiting = 'lookup';
    const code = text.match(/\bpst-?([a-z0-9]{4})\b/i), phone = parsePhone(text);
    if (code || phone) return lookupBooking(code ? `PST-${code[1].toUpperCase()}` : null, phone);
    say("No problem — I can cancel that for you. What's your booking code (it starts with PST-) or the phone number you booked with?");
  }
  function lookupBooking(code, phone) {
    const found = findUpcoming(db, biz, { code, phone }, now);
    if (!found.length) { S.misses++; say(`I couldn't find an upcoming booking with that. Try your code (PST-XXXX) or the phone number you booked with — or I can take a message for the team.`, ['Leave a message', 'Never mind']); return; }
    if (found.length > 1) { say('I found a few bookings — which one?', found.slice(0, 5).map((b) => `${b.code} · ${fmtDate(b.date)} ${fmtTime(fromMin(b.start_min))}`)); return; }
    const b = found[0];
    S.slots.cancelId = b.id; S.awaiting = 'confirm_cancel';
    say(`I found ${b.service_name}${b.staff_name ? ` with ${b.staff_name}` : ''} ${when(b.date, now.date)} at ${fmtTime(fromMin(b.start_min))}, under ${b.customer_name}. Shall I cancel it?`, ['Yes, cancel it', 'No, keep it']);
  }

  // ---------- booking flow ----------
  function startBooking() { S.flow = 'book'; S.slots = { items: [] }; S.awaiting = null; }

  const svcOf = (it) => menu.services.find((x) => x.id === it.id);
  const unresolved = () => S.slots.items.find((it) => it.type === 'service' && !it.variant_id && svcOf(it)?.variants.length);
  const itemKey = (it) => `${it.type}:${it.id}`;
  const addItems = (list) => { for (const it of list) { const have = S.slots.items.find((x) => itemKey(x) === itemKey(it)); if (!have) S.slots.items.push(it); else if (!have.variant_id && it.variant_id) have.variant_id = it.variant_id; } };
  /** Priced basket (no date = list prices). */
  const cartInfo = (date, phone) => quote(db, biz, S.slots.items, { date, phone });
  const linesText = (priced) => priced.lines.map((l) => `• ${l.variant_name ? `${l.name} (${l.variant_name})` : l.name} — ${cur(l.price_cents)}${l.discount_cents ? ` (was ${cur(l.list_price_cents)}, ${l.note})` : ''}`).join('\n');
  const staffFor = (ids, pref) => eligibleStaff(allStaff, mapping, ids, pref || null);

  function bundleOffer() {
    const sl = S.slots; sl.offered ||= [];
    const have = new Set(sl.items.filter((i) => i.type === 'service').map((i) => i.id));
    for (const b of menu.bundles) {
      if (sl.offered.includes(b.id) || sl.items.some((i) => i.type === 'bundle' && i.id === b.id)) continue;
      if (b.service_ids.length < 2 || !b.service_ids.every((id) => have.has(id))) continue;
      const separate = priceItems(menu, sl.items.filter((i) => i.type === 'service' && b.service_ids.includes(i.id))).list_cents;
      if (b.price_cents >= separate) continue;
      sl.offered.push(b.id); sl.offerBundle = b.id;
      return `Good news — our ${b.name} bundle covers that for ${cur(b.price_cents)} instead of ${cur(separate)} (you save ${cur(separate - b.price_cents)}). Want the bundle?`;
    }
    return null;
  }
  function acceptBundle() {
    const sl = S.slots, b = menu.bundles.find((x) => x.id === sl.offerBundle);
    if (b) { sl.items = sl.items.filter((i) => !(i.type === 'service' && b.service_ids.includes(i.id))); sl.items.push({ type: 'bundle', id: b.id, variant_id: null }); }
    sl.offerBundle = null;
  }

  function extractBooking() {
    const sl = S.slots; sl.items ||= [];
    // "also a beard trim" at any point: add it, and re-check the time (the appointment just got longer)
    if (sl.items.length && /\b(also|add|plus|as well)\b/.test(t)) {
      const m = matchMenu(text, menu);
      if (m.items.length) {
        const before = sl.items.length;
        addItems(m.items);
        if (sl.items.length > before) say(`${V.ok} I've added ${m.items.map((i) => (i.type === 'bundle' ? menu.bundles : menu.services).find((x) => x.id === i.id)?.name).filter(Boolean).join(' and ')}.`);
        if (sl.time) { sl.pref = { exact: sl.time }; sl.time = null; }
        if (['name', 'phone'].includes(S.awaiting)) return;
      }
    }
    if (S.awaiting === 'name') { const n = parseName(text, { loose: true }); if (n) sl.name = n; const p = parsePhone(text); if (p) sl.phone = p; return; }
    if (S.awaiting === 'phone') { const p = parsePhone(text); if (p) sl.phone = p; return; }
    if (S.awaiting === 'variant') {
      const it = unresolved(), v = it && matchVariant(text, svcOf(it));
      if (v) it.variant_id = v.id;
    }
    const adding = /\b(also|add|plus|as well|too|and a)\b/.test(t);
    if (!sl.items.length || adding || ['service', 'change', 'more'].includes(S.awaiting)) {
      const m = matchMenu(text, menu);
      if (m.items.length) { addItems(m.items); sl.candidates = null; sl.category = null; }
      else if (m.category && !sl.items.length) sl.category = m.category.id;
      else if (m.candidates.length > 1 && !sl.items.length) sl.candidates = m.candidates.map((x) => x.id);
    }
    const d = parseDate(text, now.date);
    if (d) { if (d !== sl.date) { sl.time = null; sl.staff_id = sl.staff_pref || null; } sl.date = d; }
    const tm = parseTime(text, { bare: S.awaiting === 'time' });
    if (tm && !(d && !/(am|pm|:|\bat\b|noon|midday|morning|afternoon|evening|arvo|after|before)/.test(t))) { sl.pref = tm; sl.time = null; }
    const st = matchStaff(text, allStaff);
    if (st) { sl.staff_pref = st.id; sl.staff_id = st.id; sl.time = null; }
  }

  function advanceBooking() {
    const sl = S.slots; sl.items ||= [];
    // 1. what are they booking?
    if (!sl.items.length) {
      S.awaiting = 'service';
      if (!services.length && !menu.bundles.length) { startMessage("I can't book online just yet because our services aren't set up. "); return; }
      if (sl.category) {
        const cat = menu.categories.find((c) => c.id === sl.category); sl.category = null;
        const list = catServices(cat.id);
        say(`${V.ok} Here's our ${cat.name.toLowerCase()} menu:\n${list.map(svcLine).join('\n')}\nWhat would you like?`, list.slice(0, 8).map((x) => x.name)); return;
      }
      if (sl.candidates?.length > 1) { say('Which one did you mean?', sl.candidates.map((id) => services.find((x) => x.id === id)?.name).filter(Boolean).slice(0, 8)); return; }
      const many = services.length > 8 && menu.categories.length > 1;
      say(`${V.ok} What would you like to book?`, many ? [...menu.categories.filter((c) => catServices(c.id).length).map((c) => c.name), ...(menu.bundles.length ? ['Deals'] : [])].slice(0, 8) : services.slice(0, 8).map((x) => x.name)); return;
    }
    // 2. options (hair length etc.)
    const need = unresolved();
    if (need) {
      const svc = svcOf(need); S.awaiting = 'variant';
      say(`For ${svc.name}, which option suits you?\n${svc.variants.map((v) => `• ${v.name} — ${cur(v.price_cents)} (${dur(v.duration_min)})`).join('\n')}`, svc.variants.map((v) => v.name)); return;
    }
    // 3. a cheaper bundle?
    if (S.awaiting !== 'bundle_offer') {
      const offer = bundleOffer();
      if (offer) { S.awaiting = 'bundle_offer'; say(offer, ['Yes, use the bundle', 'No, keep separate']); return; }
    }
    const info = cartInfo();
    const pseudo = { duration_min: info.duration_min };
    const ids = info.service_ids;
    const people = staffFor(ids, sl.staff_pref);
    // 4. date
    if (!sl.date) {
      S.awaiting = 'date';
      const days = nextAvailableDays({ biz, service: pseudo, from: now.date, staff: people, bookingsByDate: (d) => bookingsOn(db, biz.id, d), now, preferId: sl.staff_pref, limit: 4 });
      if (!days.length) { startMessage(`${V.sorry} — I can't see any free times for that in the next few weeks. `); return; }
      say(`${info.lines.map((l) => l.name).join(' + ')}: ${cur(info.total_cents)}, about ${dur(info.duration_min)}. Which day suits you?`, [...days.map((d) => (d.date === now.date ? 'Today' : d.date === addDays(now.date, 1) ? 'Tomorrow' : fmtDate(d.date))), 'Add another service'].slice(0, 5));
      return;
    }
    // 5. time
    const slotsOn = (date) => freeSlots({ biz, service: pseudo, date, staff: people, dayBookings: bookingsOn(db, biz.id, date), now, preferId: sl.staff_pref || null });
    if (!sl.time) {
      const all = slotsOn(sl.date);
      const dayLabel = when(sl.date, now.date), dayPlain = fmtDate(sl.date, now.date);
      if (!all.length) {
        const closed = !dayWindow(biz, sl.date);
        const days = nextAvailableDays({ biz, service: pseudo, from: addDays(sl.date, 1), staff: people, bookingsByDate: (d) => bookingsOn(db, biz.id, d), now, preferId: sl.staff_pref, limit: 3 });
        sl.date = null; sl.pref = null; S.awaiting = 'date';
        if (!days.length) { startMessage(`${closed ? "We're closed that day" : 'Nothing is free then'}, and I can't see another opening soon. `); return; }
        say(`${closed ? "We're closed that day" : `${V.sorry}, ${dayPlain} is fully booked`}. How about ${days.map((d) => fmtDate(d.date, now.date)).join(', or ')}?`, days.map((d) => (d.date === addDays(now.date, 1) ? 'Tomorrow' : fmtDate(d.date))));
        return;
      }
      const pref = sl.pref;
      const match = applyPreference(all, pref);
      if (pref?.exact && match.length) { sl.time = match[0].time; sl.staff_id = match[0].staff.id; sl.pref = null; }
      else {
        S.awaiting = 'time';
        const show = pref?.exact ? nearest(all, pref.exact, 4) : spread(match.length ? match : all, 6);
        const lead = pref?.exact ? `${V.sorry}, ${fmtTime(pref.exact)} isn't free ${dayLabel}. Closest times:`
          : pref && !match.length ? `Nothing free in that window ${dayLabel}. Here's what is:` : `Here's what's free ${dayLabel} (${dur(info.duration_min)} appointment):`;
        say(lead, show.map((x) => fmtTime(x.time)));
        sl.pref = null;
        return;
      }
    }
    // 6. name
    if (!sl.name) {
      if (conv.customer_name) sl.name = conv.customer_name;
      else { S.awaiting = 'name'; say(`${V.ok} ${fmtTime(sl.time)} ${when(sl.date, now.date)} works. What name should I put the booking under?`); return; }
    }
    // 7. phone (the confirmation and reminder texts go here)
    if (!sl.phone) {
      if (conv.customer_phone) sl.phone = conv.customer_phone;
      else { S.awaiting = 'phone'; say(`Thanks ${sl.name.split(' ')[0]}. And a mobile number? ${biz.sms_enabled ? "I'll text your confirmation and a reminder on the day." : "In case we need to reach you."}`); return; }
    }
    // 8. confirm (priced for that day + this customer, so specials and member rates show)
    S.awaiting = 'confirm';
    const priced = cartInfo(sl.date, sl.phone);
    const who = sl.staff_id ? allStaff.find((x) => x.id === sl.staff_id)?.name : '';
    const savings = priced.discount_cents ? `\nYou're saving ${cur(priced.discount_cents)}${priced.discount_note ? ` (${priced.discount_note})` : ''}.` : '';
    say(`Just to confirm:\n${linesText(priced)}\n• ${fmtDate(sl.date, now.date)} at ${fmtTime(sl.time)}${who ? ` with ${who}` : ''}\n• Total ${cur(priced.total_cents)} · ${dur(priced.duration_min)}${savings}\n• ${sl.name}, ${sl.phone}\nShall I book it?`, ['Yes, book it', 'Change time', 'Change day', 'Add another service', 'Never mind']);
  }

  function confirmBooking() {
    const sl = S.slots;
    try {
      const b = createBooking(db, biz, { items: sl.items, staffId: sl.staff_id || null, date: sl.date, time: sl.time, name: sl.name, phone: sl.phone, conversationId: conv.id ?? null, now });
      out.customer = { name: sl.name, phone: sl.phone };
      out.outcome = 'booked';
      const policy = biz.cancel_policy ? `\n${biz.cancel_policy}` : '';
      const texts = biz.sms_enabled && normalizePhone(sl.phone, biz.country_code)
        ? `\nI'm texting a confirmation to ${sl.phone}${biz.reminder_enabled ? ' and will send a reminder on the day' : ''}.` : '';
      say(`${V.done}${V.tick}\n${b.service_name}${b.staff_name ? ` with ${b.staff_name}` : ''} — ${fmtDate(b.date, now.date)} at ${fmtTime(fromMin(b.start_min))} (${cur(b.price_cents)}).\nYour booking code is ${b.code} (keep it to cancel or change).${texts}${policy}\nSee you then${V.sparkle}`, ['Opening hours', 'Where are you?', 'Thanks!']);
      reset();
    } catch (e) {
      if (e.message !== 'slot_taken') throw e;
      sl.time = null; sl.pref = null;
      say(`${V.sorry} — that time was just taken by someone else.`);
      advanceBooking();
    }
  }

  // =============================== dispatcher ===============================
  if (!text) return done();
  const intent = detectIntent(text);

  // global escapes
  if (S.flow && (/^(never ?mind|nevermind|forget it|start over|reset|stop)\b/.test(t) || (S.flow === 'book' && !['confirm', 'bundle_offer'].includes(S.awaiting) && isNo(text) && !S.awaiting?.startsWith('serv')))) {
    reset(); say(`No problem! Anything else I can help with?`, MENU); return done();
  }

  if (S.flow === 'message') {
    if (S.awaiting === 'name') { const n = parseName(text, { loose: true }); if (n) S.slots.name = n; else { say("Sorry, I didn't catch your name — what should I call you?"); return done(); } }
    else if (S.awaiting === 'phone') { const p = parsePhone(text); if (p) S.slots.phone = p; else { say("That doesn't look like a phone number — could you type it with the area code?"); return done(); } }
    else if (S.awaiting === 'note') S.slots.note = text.slice(0, 500);
    out.customer = { name: S.slots.name, phone: S.slots.phone };
    advanceMessage(); return done();
  }

  if (S.flow === 'cancel') {
    if (S.awaiting === 'confirm_cancel') {
      if (isYes(text)) {
        const b = db.prepare('SELECT * FROM bookings WHERE id = ? AND user_id = ?').get(S.slots.cancelId, biz.id);
        const { late } = cancelBooking(db, biz, b, now);
        out.outcome = 'cancelled';
        say(`Done — your ${b.service_name} on ${fmtDate(b.date)} is cancelled.${late && biz.cancel_policy ? `\n${biz.cancel_policy}` : ''}\nWould you like to book a new time?`, ['Book an appointment', 'No thanks']);
        reset();
      } else if (isNo(text)) { reset(); say('Okay, I\'ve kept your booking. Anything else?', MENU); }
      else say('Should I cancel it? (yes or no)', ['Yes, cancel it', 'No, keep it']);
      return done();
    }
    if (intent === 'message') return startMessage(), done();
    const code = text.match(/\bpst-?([a-z0-9]{4})\b/i), phone = parsePhone(text);
    if (code || phone) lookupBooking(code ? `PST-${code[1].toUpperCase()}` : null, phone);
    else if (S.misses >= 2) startMessage("I'm having trouble finding it. "); else { S.misses++; say('I need your booking code (PST-XXXX) or the phone number you booked with.', ['Leave a message', 'Never mind']); }
    return done();
  }

  if (S.flow === 'book') {
    if (intent === 'cancel' && /\b(my|existing|the)\b.*\b(booking|appointment|appt)\b/.test(t)) return startCancel(), done();
    if (intent === 'message') return startMessage(), done();
    if (S.awaiting === 'bundle_offer') {
      if (isYes(text) || /\bbundle\b/.test(t)) acceptBundle(); else S.slots.offerBundle = null;
      S.awaiting = null; return advanceBooking(), done();
    }
    if (/add (another|more|a) (service|treatment)|another service/.test(t) && S.awaiting !== 'service') { S.awaiting = 'more'; say('Sure — what else would you like to add?', services.slice(0, 8).map((x) => x.name)); return done(); }
    if (S.awaiting === 'confirm') {
      if (/change (the )?(service|treatment)/.test(t)) { S.slots.items = []; S.slots.offered = []; return advanceBooking(), done(); }
      if (/change (the )?time|different time|another time|earlier|later/.test(t)) { S.slots.time = null; S.slots.pref = null; return advanceBooking(), done(); }
      if (/change (the )?(day|date)|different day|another day/.test(t)) { S.slots.date = null; S.slots.time = null; S.slots.pref = null; return advanceBooking(), done(); }
      if (isYes(text)) return confirmBooking(), done();
      if (isNo(text)) { reset(); say('No problem, nothing has been booked. Anything else?', MENU); return done(); }
      extractBooking(); return advanceBooking(), done();
    }
    const before = JSON.stringify([S.slots.items, S.slots.category, S.slots.candidates, S.slots.date, S.slots.time, S.slots.pref, S.slots.name, S.slots.phone, S.slots.staff_id]);
    extractBooking();
    const progressed = before !== JSON.stringify([S.slots.items, S.slots.category, S.slots.candidates, S.slots.date, S.slots.time, S.slots.pref, S.slots.name, S.slots.phone, S.slots.staff_id]);
    if (!progressed && sideQuestion()) { advanceBooking(); return done(); }
    if (!progressed) { S.misses++; if (S.misses >= 3) return startMessage("I'm struggling to book that one. "), done(); }
    else S.misses = 0;
    advanceBooking(); return done();
  }

  // ---------- no active flow ----------
  if (S.awaiting === 'offer_message' && isYes(text)) return startMessage(), done();
  S.awaiting = null;

  if (intent === 'cancel') return startCancel(), done();
  if (intent === 'message') return startMessage(), done();
  const m = matchMenu(text, menu);
  const hasWhen = parseDate(text, now.date) || /\b(at|around|after|before)\s+\d|\d\s*(am|pm)\b/.test(t);
  const several = m.items.length >= 2 || m.items[0]?.type === 'bundle'; // naming a combination reads as "I want these"
  if (intent === 'book' || (m.items.length && (hasWhen || several) && intent !== 'price')) { startBooking(); extractBooking(); advanceBooking(); return done(); }
  if (sideQuestion()) { if (!out.quick.length) out.quick = MENU; return done(); }
  if (intent === 'greeting') { const g = greeting(biz, now); say(g.text, g.quick); return done(); }
  if (intent === 'bye') { say(V.bye); return done(); }
  if (m.items.length || m.category) { answerPrice(m); out.quick = [m.items.length ? 'Book ' + (menu.services.find((x) => x.id === m.items[0].id)?.name || menu.bundles.find((x) => x.id === m.items[0].id)?.name) : 'Book an appointment', 'Prices', 'Deals']; return done(); }

  S.misses++;
  if (S.misses >= 2) { S.awaiting = 'offer_message'; say("I'm not sure I can help with that one. Would you like me to take a message for the team?", ['Yes, please', 'No thanks', ...MENU.slice(0, 2)]); }
  else say("I can book an appointment, share prices and opening hours, or take a message for the team. What would you like to do?", MENU);
  return done();
}
