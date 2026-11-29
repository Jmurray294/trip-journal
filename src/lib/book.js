// Photo book: the pages, worked out from a trip and its written draft. Pure (no DOM), so it can be tested;
// src/lib/bookRender.js draws them.
//
// A draft (stored on the trip as trip.book.draft) refers to photos by ref: "<entry id>#<photo index>".
// draft = { title, subtitle, cover, intro, chapters: [{ heading, when, place, story, hero, photos: [ref] }],
//           captions: { ref: text }, closing }

// Page sizes in inches. Shutterfly takes page images (no bleed); Lulu and Blurb take a PDF with
// 0.125in bleed on every edge; home printing is a plain letter-size PDF.
export const SIZES = {
  shutterfly: { label: 'Shutterfly · 11 × 8 in', w: 11, h: 8, bleed: 0, output: 'images' },
  lulu: { label: 'Lulu · 11 × 8.5 in', w: 11, h: 8.5, bleed: 0.125, output: 'pdf' },
  blurb: { label: 'Blurb · 10 × 8 in', w: 10, h: 8, bleed: 0.125, output: 'pdf' },
  home: { label: 'Print at home · 11 × 8.5 in', w: 11, h: 8.5, bleed: 0, output: 'pdf' },
};

// fewest pages the printers accept for a hardcover photo book
export const MIN_PAGES = { shutterfly: 20, lulu: 24, blurb: 20, home: 0 };

import { tripSpan } from './stages.js';
import { haversineKm } from './geo.js';

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// "Nov 2" → "Mon Nov 2", with the year taken from the trip's span, so the writer never has to guess the
// day of the week. Text it can't read, or that already names a weekday, comes back unchanged.
export function withWeekday(text, trip) {
  const s = String(text || '').trim();
  const m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})\b/i.exec(s);
  if (!m || /\b(sun|mon|tue|wed|thu|fri|sat)/i.test(s)) return s;
  const mo = MON.indexOf(m[1].toLowerCase());
  if (mo < 0) return s;
  const span = tripSpan(trip || {});
  const years = span ? [...new Set([span[0].getFullYear(), span[1].getFullYear()])] : [new Date().getFullYear()];
  const week = 7 * 86400000;
  const dates = years.map((y) => new Date(y, mo, +m[2]));
  const d = (span && dates.find((x) => x >= +span[0] - week && x <= +span[1] + week)) || dates[0];
  return WEEKDAYS[d.getDay()] + ' ' + s;
}

export const photoRef = (entry, i) => `${entry.id}#${i}`;

// what an entry is, for the writer: 'journal' (what you wrote or dictated — the heart of the book),
// 'booking' (the plan, same test as the Itinerary tab) or 'photos' (an album import)
export const entryType = (d) => (d.source === 'photos' ? 'photos' : d.booking || d.kind ? 'booking' : 'journal');

// journal entries written since the book was (so the app can offer to write it again)
export function newSinceWritten(trip, draft) {
  if (!draft || !draft.written) return 0;
  return (trip.days || []).filter((d) => entryType(d) === 'journal' && typeof d.added === 'number' && d.added > draft.written).length;
}

// every photo in the trip, in itinerary order
export function collectPhotos(trip) {
  const out = [];
  (trip.days || []).forEach((d, entryIndex) => {
    (d.photos || []).forEach((p, i) => out.push({ ref: photoRef(d, i), photo: p, entryIndex, label: (p.label || '').trim() }));
  });
  return out;
}

export function photoByRef(trip, ref) {
  const [id, i] = String(ref || '').split('#');
  const d = (trip.days || []).find((x) => x.id === id);
  return d && d.photos ? d.photos[Number(i)] || null : null;
}

// itinerary bookings as short lines (for the writer, and the "at a glance" page)
export function bookingLines(trip, { weekdays = false } = {}) {
  return (trip.days || []).filter((d) => d.booking || (d.source === 'email' && d.kind)).map((d) => {
    const b = d.booking || {};
    return [d.kind, weekdays ? withWeekday(d.date, trip) : d.date, d.title, b.provider && b.provider !== d.title ? b.provider : '', d.place].filter(Boolean).join(' · ');
  });
}

// group a chapter's photos onto pages: 1, 2, 3 or 4 to a page, never leaving a lone photo after a full page
export function chunkPhotos(refs) {
  const out = [];
  let rest = [...refs];
  while (rest.length) {
    const n = rest.length === 4 ? 4 : rest.length >= 5 ? (rest.length === 5 ? 2 : 3) : rest.length;
    out.push(rest.slice(0, n));
    rest = rest.slice(n);
  }
  return out;
}

const located = (trip) => {
  const seen = new Set();
  return (trip.days || []).filter((d) => typeof d.lon === 'number' && typeof d.lat === 'number' && d.place)
    .filter((d) => { const k = d.place.trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
};

// The book's map: where everyone came from (a gathering's trip.from), then the places in trip order.
// A gathering's map is about getting here: Home first, then only journal/photo places more than
// ~50 miles away (bookings and plan items are local errands, like an RV rental lot, and nearby
// outings would sit on top of the Home pin).
const NEARBY_KM = 80;
export function bookStops(trip) {
  let stops = located(trip).map((d) => ({ name: d.place.trim(), lon: d.lon, lat: d.lat, d }));
  if (trip.gathering) {
    const home = stops.find((s) => /^home$/i.test(s.name));
    stops = stops.filter((s) => s !== home && entryType(s.d) !== 'booking'
      && !(home && haversineKm([home.lon, home.lat], [s.lon, s.lat]) < NEARBY_KM));
    if (home) stops = [home, ...stops];
  }
  stops = stops.map(({ d, ...s }) => s); // eslint-disable-line no-unused-vars
  const from = (trip.from || '').trim();
  if (from && typeof trip.fromLon === 'number' && typeof trip.fromLat === 'number' && !stops.some((s) => s.name.toLowerCase() === from.toLowerCase())) {
    stops = [{ name: from, lon: trip.fromLon, lat: trip.fromLat }, ...stops];
  }
  return stops;
}

export function buildPages(trip, draft) {
  if (!draft) return [];
  const pages = [];
  const exists = (ref) => !!ref && !!photoByRef(trip, ref);
  pages.push({ type: 'cover', title: draft.title || trip.title, subtitle: draft.subtitle || '', dates: trip.dates || '', photo: exists(draft.cover) ? draft.cover : '' });
  if ((draft.intro || '').trim()) pages.push({ type: 'text', eyebrow: trip.place || 'Our trip', heading: draft.title || trip.title, body: draft.intro });
  if (bookStops(trip).length >= 2) pages.push({ type: 'map' });
  (draft.chapters || []).forEach((c, ci) => {
    pages.push({ type: 'chapter', ci, heading: c.heading, when: c.when, place: c.place, story: c.story, quote: c.quote || '', photo: exists(c.hero) ? c.hero : '' });
    for (const group of chunkPhotos((c.photos || []).filter(exists))) pages.push({ type: 'photos', ci, photos: group });
  });
  const lines = bookingLines(trip);
  for (let i = 0; i < lines.length; i += 14) pages.push({ type: 'glance', items: lines.slice(i, i + 14) });
  if ((draft.closing || '').trim() || trip.song) {
    pages.push({ type: 'closing', body: draft.closing || '', song: trip.song && trip.song.lines && trip.song.lines.length ? { title: trip.song.title, lines: trip.song.lines } : null });
  }
  return pages.map((p, i) => ({ ...p, n: i + 1 }));
}

// photos the draft doesn't use anywhere (to add back in the editor)
export function unusedPhotos(trip, draft) {
  const used = new Set([draft && draft.cover, ...((draft && draft.chapters) || []).flatMap((c) => [c.hero, ...(c.photos || [])])].filter(Boolean));
  return collectPhotos(trip).filter((p) => !used.has(p.ref));
}

// the writer's answer (photo ids p0, p1, ...) as a stored draft (photo refs)
export function draftFromWriter(answer, sentRefs) {
  const ref = (id) => (id && sentRefs[id]) || '';
  const captions = {};
  for (const [id, text] of Object.entries(answer.captions || {})) if (ref(id)) captions[ref(id)] = text;
  return {
    title: answer.title || '', subtitle: answer.subtitle || '', cover: ref(answer.cover), intro: answer.intro || '',
    chapters: (answer.chapters || []).map((c) => ({
      heading: c.heading || '', when: c.when || '', place: c.place || '', story: c.story || '', quote: c.quote || '',
      hero: ref(c.hero), photos: (c.photos || []).map(ref).filter(Boolean),
    })),
    captions, closing: answer.closing || '', written: Date.now(),
  };
}
