import { coverPhoto } from './cover.js';
import { guestNames, isGathering, namesFrom, planLists } from './gathering.js';
import { datesRange, tripSpan } from './stages.js';

// A copy of a trip for the family website: one zip with trip.json and the photos and song in it.
// Fields are picked one by one, like supabase/followers.sql does, so nothing private slips in:
// never costs, bookings, confirmation numbers, links, documents, map points or a street address.

const pad = (n) => String(n).padStart(2, '0');
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const text = (s) => String(s || '').trim();
// "Lewisville, TX" is fine; "123 Main St" isn't
const town = (s) => (/\d/.test(text(s)) || /^home$/i.test(text(s)) ? '' : text(s));

// an entry's day label ("Nov 26") as a date, in whichever year of the trip it falls
function entryDay(d, span) {
  const label = text(d.date);
  if (!label) return null;
  const years = span ? [...new Set([span[0].getFullYear(), span[1].getFullYear()])] : [new Date().getFullYear()];
  const at = years.map((y) => datesRange(/\b20\d{2}\b/.test(label) ? label : `${label}, ${y}`)).filter((r) => r && isoDay(r[0]) === isoDay(r[1])).map((r) => r[0]);
  return at.find((x) => span && x >= span[0] && x <= span[1]) || at[0] || null;
}

// { doc, photos: [{ row, photo }], audio } — `doc` is trip.json; download() fills in each row's file
export function tripCopy(trip) {
  const span = tripSpan(trip);
  const g = isGathering(trip);
  const days = trip.days || [];
  const plan = planLists(trip);
  const cover = coverPhoto(trip);
  const shown = days.filter((d) => d.type !== 'cost' && d.kind !== 'Plan' && !(d.booking && typeof d.booking === 'object'));
  const iso = (d) => (d ? isoDay(d) : '');
  const photos = shown.flatMap((d) => (d.photos || []).map((p) => ({
    photo: p,
    row: {
      file: '', label: text(p.label), by: text(p.by || d.by), date: p.taken ? iso(new Date(p.taken)) : iso(entryDay(d, span)),
      ...(cover && cover.p === p ? { cover: true } : {}),
    },
  })));
  const song = trip.song && (trip.song.audioPath || trip.song.audio || (trip.song.lines || []).length) ? trip.song : null;
  return {
    photos,
    audio: song && (song.audio || song.audioPath) ? song : null,
    doc: {
      kind: 'murray-trip', version: 1, id: String(trip.id), title: text(trip.title) || 'Our trip', place: town(trip.place), dates: text(trip.dates),
      start: span ? isoDay(span[0]) : '', end: span ? isoDay(span[1]) : '', gathering: g,
      coming: g ? guestNames(days) : namesFrom((Array.isArray(trip.companions) ? trip.companions : [trip.companions]).map((c) => (c && typeof c === 'object' ? c.name : c) || '').join(',')),
      schedule: g ? plan.time.map((d) => ({ day: iso(entryDay(d, span)), time: text(d.time), until: text(d.until), title: text(d.title) })).filter((x) => x.title) : [],
      bring: g ? plan.bring.map((d) => ({ title: text(d.title), who: text(d.who) })).filter((x) => x.title && x.who) : [],
      // what people wrote; a booking-like entry's note can hold confirmation numbers, so those stay out
      notes: shown.filter((d) => !d.kind && text(d.note)).map((d) => ({
        day: iso(entryDay(d, span)), title: d.source === 'photos' ? '' : text(d.title), place: g ? '' : town(d.place), note: text(d.note), by: text(d.by),
      })),
      photos: photos.map((x) => x.row),
      song: song ? { title: text(song.title), lines: (song.lines || []).map(String), file: '' } : null,
    },
  };
}

const EXT = { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/wav': 'wav', 'audio/ogg': 'ogg' };

// Builds the zip. `getBlob(photo or song)` fetches one file. Returns { zip, missed }: how many files couldn't be read.
export async function buildCopy(trip, { JSZip, getBlob, onProgress }) {
  const { doc, photos, audio } = tripCopy(trip);
  const zip = new JSZip();
  let next = 0, done = 0, missed = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < photos.length) {
      const i = next++;
      const blob = await getBlob(photos[i].photo).catch(() => null);
      if (blob && blob.size) {
        photos[i].row.file = `photos/${String(i + 1).padStart(3, '0')}.${EXT[blob.type] || 'jpg'}`;
        zip.file(photos[i].row.file, blob);
      } else missed++;
      onProgress && onProgress(++done, photos.length);
    }
  }));
  doc.photos = doc.photos.filter((r) => r.file);
  if (audio) {
    const blob = await getBlob(audio).catch(() => null);
    if (blob && blob.size) { doc.song.file = `song.${EXT[blob.type] || 'mp3'}`; zip.file(doc.song.file, blob); } else missed++;
  }
  zip.file('trip.json', JSON.stringify(doc, null, 1));
  return { zip, missed };
}
