import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectIntent, matchFaq, matchService, parseDate, parseName, parsePhone, parseTime } from '../src/nlu.js';

const NOW = '2026-06-15'; // a Monday

test('parseDate: relative words, weekdays, explicit dates', () => {
  const d = (t) => parseDate(t, NOW);
  assert.equal(d('tomorrow'), '2026-06-16');
  assert.equal(d('day after tomorrow'), '2026-06-17');
  assert.equal(d('today please'), NOW);
  assert.equal(d('can I come friday'), '2026-06-19');
  assert.equal(d('monday'), '2026-06-22'); // today is Monday -> next one
  assert.equal(d('20/6'), '2026-06-20');
  assert.equal(d('3 july'), '2026-07-03');
  assert.equal(d('july 3rd'), '2026-07-03');
  assert.equal(d('the 20th'), '2026-06-20');
  assert.equal(d('the 10th'), '2026-07-10'); // already passed this month
  assert.equal(d('2026-07-01'), '2026-07-01');
  assert.equal(d('Mon 29 Jun'), '2026-06-29', 'quick-reply labels with a weekday AND a date use the date');
  assert.equal(d('1 jan'), '2027-01-01'); // rolls to next year
  assert.equal(d('31/2'), null); // not a real date
  assert.equal(d('hello there'), null);
});

test('parseTime: exact, ranges, vague, ambiguous hours', () => {
  assert.deepEqual(parseTime('3pm'), { exact: '15:00' });
  assert.deepEqual(parseTime('at 3:30 pm'), { exact: '15:30' });
  assert.deepEqual(parseTime('15:45'), { exact: '15:45' });
  assert.deepEqual(parseTime('around 3'), { exact: '15:00' }); // salon => afternoon
  assert.deepEqual(parseTime('at 10'), { exact: '10:00' });
  assert.deepEqual(parseTime('after 5pm'), { from: '17:00' });
  assert.deepEqual(parseTime('before 11'), { to: '11:00' });
  assert.deepEqual(parseTime('12pm'), { exact: '12:00' });
  assert.deepEqual(parseTime('12am'), { exact: '00:00' });
  assert.deepEqual(parseTime('noon'), { exact: '12:00' });
  assert.deepEqual(parseTime('morning'), { from: '08:00', to: '12:00' });
  assert.deepEqual(parseTime('3', { bare: true }), { exact: '15:00' });
  assert.equal(parseTime('3'), null);
  assert.equal(parseTime('the 20th'), null, 'dates are not times');
  assert.equal(parseTime('20/6'), null);
  assert.equal(parseTime('0412 345 678'), null, 'phone numbers are not times');
});

test('parsePhone / parseName', () => {
  assert.equal(parsePhone('call 0412 345 678 thanks'), '0412 345 678');
  assert.equal(parsePhone('+61 412 345 678'), '+61 412 345 678');
  assert.equal(parsePhone('2026-06-20'), null);
  assert.equal(parsePhone('12345'), null);
  assert.equal(parseName('my name is jo smith and my number'), 'Jo Smith');
  assert.equal(parseName("it's Priya"), 'Priya');
  assert.equal(parseName('Priya', { loose: true }), 'Priya');
  assert.equal(parseName('yes', { loose: true }), null);
  assert.equal(parseName('a long sentence about hair colour and more', { loose: true }), null);
});

const SVCS = [{ id: 1, name: "Women's Cut" }, { id: 2, name: "Men's Cut" }, { id: 3, name: 'Colour' }, { id: 4, name: 'Beard Trim' }, { id: 5, name: 'Blow Dry' }];
const svc = (t) => { const r = matchService(t, SVCS); return r.match ? r.match.name : `?${r.candidates.map((c) => c.name).sort().join('|')}`; };

test('matchService: names, synonyms, ambiguity', () => {
  assert.equal(svc('a colour please'), 'Colour');
  assert.equal(svc('I want to dye my hair'), 'Colour');
  assert.equal(svc('balayage'), 'Colour');
  assert.equal(svc('beard trim'), 'Beard Trim');
  assert.equal(svc('blowdry'), 'Blow Dry');
  assert.equal(svc('mens haircut'), "Men's Cut");
  assert.equal(svc('haircut'), "?Men's Cut|Women's Cut", 'ambiguous between the two cuts, not the beard trim');
  assert.equal(svc('xyzzy'), '?');
});

test('detectIntent', () => {
  const cases = { 'what time do you open': 'hours', 'how much is a haircut': 'price', 'I want to book': 'book', 'cancel my appt': 'cancel', 'can I speak to someone': 'message', 'where are you': 'location', hello: 'greeting', 'thanks!': 'thanks', 'what do you offer': 'services', 'blah': null };
  for (const [t, i] of Object.entries(cases)) assert.equal(detectIntent(t), i, t);
});

test('matchFaq needs real overlap', () => {
  const faqs = [{ question: 'Do you take walk-ins?', keywords: 'walk walkin walk-in', answer: 'yes' }, { question: 'Is there parking?', keywords: 'parking park car', answer: 'yes' }];
  assert.equal(matchFaq('do you do walk ins', faqs)?.question, 'Do you take walk-ins?');
  assert.equal(matchFaq('where can I park my car', faqs)?.question, 'Is there parking?');
  assert.equal(matchFaq('tell me a joke', faqs), null);
});
