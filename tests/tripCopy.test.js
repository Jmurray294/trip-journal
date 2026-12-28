import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { buildCopy, tripCopy } from '../src/lib/tripCopy.js';

const p1 = { path: 'h/a.jpg', label: 'The pies', taken: new Date(2026, 10, 27, 13).getTime() }, p2 = { path: 'h/b.jpg', by: 'Lauren' }, gone = { path: 'h/gone.jpg' };
const trip = {
  id: 't1', title: 'Thanksgiving', place: '123 Secret St', dates: 'Nov 25–28, 2026', gathering: true, cover: 'n#1', shareToken: 'TOKEN', budget: 900,
  song: { title: 'Gravy Boat', lines: ['la'], audioPath: 'h/s.mp3' },
  days: [
    { id: 'g', kind: 'Plan', planType: 'coming', title: 'Diane, Dallas and Zach' },
    { id: 's', kind: 'Plan', planType: 'time', title: 'Dinner', date: 'Nov 26', time: '4pm', detail: 'https://maps.example/secret', lat: 33.1 },
    { id: 'b', kind: 'Plan', planType: 'bring', title: 'Pies', who: 'Diane' }, { id: 'b2', kind: 'Plan', planType: 'bring', title: 'Ice' },
    { id: 'n', date: 'Nov 26', title: 'Turkey time', place: '123 Secret St', note: 'We ate.', by: 'Joe', photos: [p1, p2, gone], lat: 33.1, lon: -96.9 },
    { id: 'f', kind: 'Flight', title: 'AA 12', note: 'Conf CONF99', booking: { confirmation: 'CONF99' }, photos: [{ path: 'h/ticket.jpg' }] },
    { id: 'c', type: 'cost', title: 'Turkey', amount: 88, note: 'card 4242', photos: [{ path: 'h/receipt.jpg' }] },
  ],
};

test('the copy has the family part of a trip and nothing private', () => {
  const { doc } = tripCopy(trip);
  assert.deepEqual([doc.start, doc.end, doc.place, doc.coming], ['2026-11-25', '2026-11-28', '', ['Diane', 'Dallas', 'Zach']]);
  assert.deepEqual(doc.schedule, [{ day: '2026-11-26', time: '4pm', until: '', title: 'Dinner' }]);
  assert.deepEqual(doc.bring, [{ title: 'Pies', who: 'Diane' }]);
  assert.deepEqual(doc.notes, [{ day: '2026-11-26', title: 'Turkey time', place: '', note: 'We ate.', by: 'Joe' }]);
  assert.deepEqual(doc.photos.map((p) => [p.date, p.by, !!p.cover]), [['2026-11-27', 'Joe', false], ['2026-11-26', 'Lauren', true], ['2026-11-26', 'Joe', false]]);
  assert.doesNotMatch(JSON.stringify(doc), /Secret|TOKEN|CONF99|4242|maps\.example|33\.1|h\/|900/);
});

test('a trip over New Year puts each day in the right year, and keeps towns', () => {
  const { doc } = tripCopy({ id: 'x', title: 'NYE', place: 'Dubuque, Iowa', dates: 'Dec 30, 2026 – Jan 2, 2027', days: [{ id: 'a', date: 'Jan 1', place: 'Galena', note: 'Snow' }, { id: 'b', date: 'Dec 31', place: '9 Elm St', note: 'Cold' }] });
  assert.equal(doc.place, 'Dubuque, Iowa');
  assert.deepEqual(doc.notes.map((n) => [n.day, n.place]), [['2027-01-01', 'Galena'], ['2026-12-31', '']]);
});

test('the zip leaves out files that could not be read, and says how many', async () => {
  const { zip, missed } = await buildCopy(trip, { JSZip, getBlob: async (x) => (x === gone ? null : Object.assign(Buffer.from('abc'), { size: 3, type: x.audioPath ? 'audio/mpeg' : 'image/jpeg' })) });
  assert.equal(missed, 1);
  const doc = JSON.parse(await zip.file('trip.json').async('string'));
  assert.deepEqual(doc.photos.map((p) => p.file), ['photos/001.jpg', 'photos/002.jpg']);
  assert.equal(doc.song.file, 'song.mp3');
});
