import { useCallback, useEffect, useRef, useState } from 'react';
import { kvGet, saveJournal, SCHEMA_V, requestPersistence } from './lib/db.js';
import { migrate, normalize, newTripId, newEntryId, FAMILY } from './lib/seed.js';
import { onMediaReady } from './lib/media.js';
import { useFamily } from './lib/useFamily.js';
import { supabase } from './lib/supabase.js';
import { useInbox, fileRows, forwardingAddress, mergeTrip, moveEntry } from './lib/inbox.js';
import { useSomeday } from './lib/someday.js';
import { parseExif, parsePhotoTime, photoKey, placePhotos } from './lib/photos.js';
import { resizePhoto } from './lib/resize.js';
import { placeKey, mergeSuggestions } from './lib/explore.js';
import { sortDays } from './lib/sync.js';
import { useTravelers } from './lib/travelers.js';
import { useFollowers, announceEmail } from './lib/followers.js';
import { useContacts } from './lib/contacts.js';
import ContactsSheet from './screens/ContactsSheet.jsx';
import TripEditSheet from './screens/TripEditSheet.jsx';
import Portal from './screens/Portal.jsx';
import { coverRef } from './lib/cover.js';
import { useActivity } from './lib/activity.js';
import { BellPanel } from './components/Bell.jsx';
import Travelers from './screens/Travelers.jsx';
import Welcome from './screens/Welcome.jsx';
import { onUpdateReady, applyUpdate } from './lib/update.js';
import { GRADIENTS } from './lib/derive.js';
import FamilySheet from './screens/FamilySheet.jsx';
import SortSheet from './screens/SortSheet.jsx';
import { geocode, placeQueries, GEO_V, isHomePlace, homeCoords, renamePlaces } from './lib/geo.js';
import { todayLabel } from './lib/parser.js';
import { writeSong as composeSong, sunoText } from './lib/song.js';
import TripsHome from './screens/TripsHome.jsx';
import TripDetail from './screens/TripDetail.jsx';
import MapView from './screens/MapView.jsx';
import Albums from './screens/Albums.jsx';
import PhotoBook from './screens/PhotoBook.jsx';
import AddSheet from './screens/AddSheet.jsx';
import TabBar from './components/TabBar.jsx';
import TopBar from './components/TopBar.jsx';
import { repairTrips } from './lib/mojibake.js';
import Sidebar from './components/Sidebar.jsx';
import { attention, urgentCount } from './lib/attention.js';
import { tripSpan, tripForDay, tripStage, currentTrip } from './lib/stages.js';
import { makePlanItem, editPlanItem, scheduleIdea, shiftFrom, toggleVote, toggleGoing, guestNames, isGoing, planLists, planLine, PLAN_SECTIONS } from './lib/gathering.js';


async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e2) { return false; }
  }
}

export default function App() {
  const [loaded, setLoaded] = useState(false);
  const [trips, setTrips] = useState([]);
  const [home, setHome] = useState({ home: '', homeLon: null, homeLat: null });
  // view: null is the Trips home (the trip up next); 'someday' is the ideas board
  const [nav, setNav] = useState({ tab: 'trips', tripId: null, view: null, ideaPlace: null, bookId: null });
  // 'all': every trip on one map; a trip id: that trip's route
  const [mapSel, setMapSel] = useState({ tripId: 'all', stop: 0 });
  const [albumFilter, setAlbumFilter] = useState('all');
  const [add, setAdd] = useState(null); // { mode, tripId }
  const [song, setSong] = useState({ playing: false, progress: 0, lyricsOpen: false, audioDur: 0 });
  const [songBusy, setSongBusy] = useState(null);
  const [audioBusy, setAudioBusy] = useState(false);
  const [toast, setToast] = useState(null);

  const scroller = useRef(null);
  // Trips change through applyTrips only, which updates the ref synchronously so sync and edits
  // always build on the latest state (a queued setState could otherwise be overwritten).
  const tripsRef = useRef(trips);
  const applyTrips = useCallback((fn) => {
    // text garbled by the old email function is put right here, and syncs back fixed
    const next = repairTrips(typeof fn === 'function' ? fn(tripsRef.current) : fn);
    tripsRef.current = next;
    setTrips(next);
  }, []);
  const homeRef = useRef(home); homeRef.current = home;
  const navRef = useRef(nav); navRef.current = nav;
  const toastT = useRef(null);
  const songT = useRef(null);
  const audio = useRef(null);
  const audioSrc = useRef(null);
  const stopDictationRef = useRef(() => {});

  const [updateReady, setUpdateReady] = useState(false);
  useEffect(() => onUpdateReady(setUpdateReady), []);

  const showToast = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastT.current);
    toastT.current = setTimeout(() => setToast(null), 1900);
  }, []);

  // ---- load + persist ----
  useEffect(() => {
    (async () => {
      const raw = await kvGet('journal');
      const { changed, data } = migrate(raw, SCHEMA_V);
      const norm = normalize(data.trips);
      if (changed || norm.changed) await saveJournal({ ...data, trips: norm.trips });
      applyTrips(norm.trips);
      setHome({ home: data.home || '', homeLon: data.homeLon ?? null, homeLat: data.homeLat ?? null });
      setLoaded(true);
      requestPersistence();
    })();
  }, []);

  useEffect(() => { if (loaded) saveJournal({ trips, ...home }); }, [loaded, trips, home]);

  // ---- family sharing + sync ----
  const [familyOpen, setFamilyOpen] = useState(false);
  const family = useFamily({ getTrips: () => tripsRef.current, applyTrips, enabled: loaded });
  useEffect(() => { if (loaded) family.schedule(); }, [loaded, trips]); // eslint-disable-line react-hooks/exhaustive-deps
  // opened from a "reset your password" email: show the new-password form
  useEffect(() => { if (family.recovering) setFamilyOpen(true); }, [family.recovering]);

  // ---- forwarded emails waiting for someone to pick their trip ----
  const inbox = useInbox(family.household);
  const [sortOpen, setSortOpen] = useState(false);
  const closeSort = useCallback(() => setSortOpen(false), []);
  const fileInboxItem = async (item, choice) => {
    let tripId = choice;
    if (choice === 'new' || choice === 'new-gathering') {
      const s = item.suggestion || {};
      const g = choice === 'new-gathering';
      const t = {
        ...(g ? { gathering: true } : {}),
        id: newTripId(), title: s.title || item.subject || 'New trip', place: s.place || '', dates: s.dates || todayLabel(),
        grad: GRADIENTS[Math.floor(Math.random() * GRADIENTS.length)], planning: !!s.planning,
        statusLabel: s.planning ? 'Planning' : 'My trip', timelineLabel: 'Itinerary', members: FAMILY, song: null, days: [],
      };
      applyTrips((ts) => [t, ...ts]);
      tripId = t.id;
    }
    applyTrips((ts) => fileRows(ts, tripId, item.entries || [], item.costs || []));
    try { await inbox.close(item.id, 'filed', tripId); } catch (e) { /* the rows are already in the trip */ }
    const title = (tripsRef.current.find((t) => t.id === tripId) || {}).title;
    showToast('Added to ' + (title || 'the trip'));
  };
  // ---- someday: saved inspiration, grouped by place ----
  const someday = useSomeday(family.household);
  // ---- travelers: documents, loyalty programs, preferences ----
  const travelers = useTravelers(family.household);
  const followers = useFollowers(family.household);
  // people the family invites again and again (followers, guests): pick instead of typing
  const contacts = useContacts(family.household);
  const [contactsOpen, setContactsOpen] = useState(null); // { mode: 'followers' | 'guests' | 'manage', tripId? }
  const [editTripId, setEditTripId] = useState(null); // the trip or gathering being edited (TripEditSheet)
  const [followPreview, setFollowPreview] = useState(false);
  // ---- the bell: what's new from the trips address and the Shortcut ----
  const activity = useActivity(family.household);
  const [bellOpen, setBellOpen] = useState(false); // true = everything, or one kind from a desktop chip
  // ...and what needs a look: overdue payments, things to sort, document problems, the trip underway
  const attn = attention(trips, { toSort: inbox.items.length, travelers: travelers.list || [] });
  const bellCount = (activity.unread || 0) + urgentCount(attn);

  // ---- home base, shared with the family (households.home) so every device has it ----
  const hid = family.household && family.household.id;
  // what the server holds ('' until it has been read, so nothing is pushed over a home we haven't seen)
  const homeSynced = useRef('');
  const pushHome = (h) => {
    const s = { home: h.home, lon: h.homeLon, lat: h.homeLat };
    const key = JSON.stringify(s);
    if (key === homeSynced.current) return;
    homeSynced.current = key;
    supabase.from('households').update({ home: s }).eq('id', hid).then(() => {});
  };
  useEffect(() => {
    homeSynced.current = '';
    if (!supabase || !hid || !loaded) return;
    supabase.from('households').select('home').eq('id', hid).maybeSingle().then(({ data, error }) => {
      if (error || !data) return; // column not added yet, or offline
      const s = data.home;
      const local = homeRef.current;
      if (s && s.home) {
        homeSynced.current = JSON.stringify(s);
        if (s.home !== local.home || s.lon !== local.homeLon) setHome({ home: s.home, homeLon: s.lon ?? null, homeLat: s.lat ?? null });
      } else {
        homeSynced.current = 'none';
        if (local.home) pushHome(local); // this device knew home before it was shared
      }
    });
  }, [hid, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (supabase && hid && homeSynced.current) pushHome(home);
  }, [hid, home]); // eslint-disable-line react-hooks/exhaustive-deps
  const planPlace = async (g) => {
    const t = {
      id: newTripId(), title: g.place === 'Anywhere' ? 'Someday trip' : g.place, place: g.place === 'Anywhere' ? '' : g.place,
      dates: 'Dates to be decided', grad: GRADIENTS[Math.floor(Math.random() * GRADIENTS.length)], planning: false, possible: true,
      statusLabel: 'Possible', timelineLabel: 'Itinerary', members: FAMILY, song: null, days: [], source: 'someday',
    };
    applyTrips((ts) => [t, ...ts]);
    go({ tab: 'trips', tripId: t.id });
    showToast(`${t.title} is a possible trip — its ideas are under Documents`);
    try { await someday.plan(g.items.map((x) => x.id), t.id); } catch (e) { showToast('Could not move the ideas — try again'); }
  };
  const removeIdea = async (it) => {
    try { await someday.remove(it.id); showToast('Removed ' + it.title); } catch (e) { showToast('Could not remove — try again'); }
  };
  // the Someday page, with just one state or country's ideas when a place is picked
  const showSomeday = (place) => go({ tab: 'trips', tripId: null, view: 'someday', ideaPlace: place || null });

  const dismissInboxItem = async (item) => {
    try { await inbox.close(item.id, 'dismissed'); showToast('Dismissed'); } catch (e) { showToast('Could not dismiss — try again'); }
  };

  // synced photos/audio arrive asynchronously; re-render when one is ready
  const [, setMediaTick] = useState(0);
  useEffect(() => onMediaReady(() => setMediaTick((n) => n + 1)), []);

  // ---- geocoding: fill in anything still unplaced, ≤1 request/second ----
  const setDayCoords = (tripId, dayId, place, c) => applyTrips((ts) => ts.map((t) => t.id !== tripId ? t : {
    ...t, days: t.days.map((d) => (d.id === dayId && (d.place || '').trim() === place ? { ...d, lon: c[0], lat: c[1] } : d))
  }));
  const locating = useRef(false);
  const locateMissing = useCallback(async () => {
    if (locating.current) return;
    locating.current = true;
    try {
      // home first: "Home" places use its coordinates
      const h = homeRef.current;
      let hc = homeCoords(h);
      if (h.home && !hc) {
        const c = await geocode(h.home);
        if (c) { hc = c; setHome((cur) => (cur.home === h.home ? { ...cur, homeLon: c[0], homeLat: c[1] } : cur)); }
      }
      const offHome = (o) => hc && (o.lon !== hc[0] || o.lat !== hc[1]);
      for (const t of tripsRef.current) {
        // the trip's own place, for its pin on the all-trips map (looked up again if the place changes)
        const where = (t.place || '').trim();
        if (isHomePlace(where)) {
          if (offHome(t)) applyTrips((ts) => ts.map((x) => (x.id === t.id && isHomePlace(x.place) ? { ...x, geoPlace: where, geoV: GEO_V, lon: hc[0], lat: hc[1] } : x)));
        } else if (where && (t.geoPlace !== where || t.geoV !== GEO_V)) {
          let c = null;
          for (const q of placeQueries(where)) {
            c = await geocode(q);
            await new Promise((r) => setTimeout(r, 1100));
            if (c) break;
          }
          applyTrips((ts) => ts.map((x) => (x.id === t.id && (x.place || '').trim() === where
            ? { ...x, geoPlace: where, geoV: GEO_V, lon: c ? c[0] : undefined, lat: c ? c[1] : undefined } : x)));
        }
        // where a gathering's guests came from, for the photo book's map
        const from = (t.from || '').trim();
        if (from && t.fromPlace !== from) {
          let c = null;
          for (const q of placeQueries(from)) {
            c = await geocode(q);
            await new Promise((r) => setTimeout(r, 1100));
            if (c) break;
          }
          applyTrips((ts) => ts.map((x) => (x.id === t.id && (x.from || '').trim() === from
            ? { ...x, fromPlace: from, fromLon: c ? c[0] : undefined, fromLat: c ? c[1] : undefined } : x)));
        }
        for (let i = 0; i < (t.days || []).length; i++) {
          const d = t.days[i];
          const place = (d.place || '').trim();
          // "Home" pins at home; with no home set yet, drop any old lookup (it found Home, Washington)
          if (isHomePlace(place)) { if (hc ? offHome(d) : typeof d.lon === 'number') setDayCoords(t.id, d.id, place, hc || [undefined, undefined]); continue; }
          if (!place || typeof d.lon === 'number') continue;
          const c = await geocode(place);
          if (c) setDayCoords(t.id, d.id, place, c);
          await new Promise((r) => setTimeout(r, 1100));
        }
      }
    } finally { locating.current = false; }
  }, []);
  useEffect(() => {
    if (!loaded) return undefined;
    const t = setTimeout(locateMissing, 2500);
    const onOnline = () => locateMissing();
    window.addEventListener('online', onOnline);
    return () => { clearTimeout(t); window.removeEventListener('online', onOnline); };
  }, [loaded, locateMissing]);
  // home moved or was just placed: re-pin "Home" entries
  useEffect(() => { if (loaded && typeof home.homeLon === 'number') locateMissing(); }, [loaded, home.homeLon, home.homeLat, locateMissing]);

  // ---- song playback ----
  const stopSong = useCallback(() => {
    if (songT.current) { clearInterval(songT.current); songT.current = null; }
    if (audio.current) { try { audio.current.pause(); } catch (e) { /* ignore */ } }
  }, []);

  const playAudio = (srcUrl) => {
    if (!audio.current || audioSrc.current !== srcUrl) {
      if (audio.current) { try { audio.current.pause(); } catch (e) { /* ignore */ } }
      const a = new Audio(srcUrl);
      a.preload = 'metadata';
      a.onloadedmetadata = () => { if (isFinite(a.duration) && a.duration > 0) setSong((s) => ({ ...s, audioDur: a.duration })); };
      a.ontimeupdate = () => setSong((s) => ({ ...s, progress: a.currentTime }));
      a.onended = () => setSong((s) => ({ ...s, playing: false, progress: 0 }));
      a.onerror = () => { setSong((s) => ({ ...s, playing: false })); showToast('Could not play that audio'); };
      audio.current = a; audioSrc.current = srcUrl;
    }
    const a = audio.current;
    a.play().then(() => setSong((s) => ({ ...s, playing: true }))).catch(() => showToast('Tap play again to allow audio'));
  };

  const toggleSong = (dur, srcUrl, stillLoading) => {
    if (stillLoading) { showToast(navigator.onLine ? 'Song audio is still downloading' : 'Song audio needs a connection once'); return; }
    if (srcUrl) {
      if (song.playing && audio.current) { audio.current.pause(); setSong((s) => ({ ...s, playing: false })); return; }
      playAudio(srcUrl); return;
    }
    if (song.playing) { stopSong(); setSong((s) => ({ ...s, playing: false })); return; }
    stopSong();
    setSong((s) => ({ ...s, playing: true }));
    // no audio attached: simulate playback so the lyrics still follow along
    songT.current = setInterval(() => {
      setSong((s) => {
        const np = s.progress + 1;
        if (np >= dur) { clearInterval(songT.current); songT.current = null; return { ...s, progress: 0, playing: false }; }
        return { ...s, progress: np };
      });
    }, 1000);
  };

  // ---- navigation ----
  const resetScroll = () => requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = 0; });
  const go = (patch) => {
    stopSong(); stopDictationRef.current();
    setSong((s) => ({ ...s, playing: false, progress: 0, lyricsOpen: false }));
    setNav((n) => ({ ...n, bookId: null, section: null, ...patch }));
    resetScroll();
  };

  // Android back button / browser back: step back through the app instead of leaving it.
  useEffect(() => {
    const depth = (nav.view && nav.tab === 'trips' ? 1 : 0) + (nav.tripId && nav.tab === 'trips' ? 1 : 0) + (nav.bookId ? 1 : 0);
    const cur = (history.state && history.state.tj) || 0;
    if (depth > cur) history.pushState({ tj: depth }, '');
    else if (depth < cur) history.replaceState({ tj: depth }, '');
  }, [nav]);
  useEffect(() => {
    const onPop = () => {
      const n = navRef.current;
      if (n.bookId) go({ bookId: null });
      else if (n.tripId) go({ tripId: null });
      else if (n.view) go({ view: null });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  });

  // ---- mutations ----
  const updateTrip = (id, fn) => applyTrips((ts) => ts.map((t) => (t.id === id ? fn(t) : t)));

  // ---- the trip Photos, Dictate and + add to: the one you're in, else the one you last picked (while it's
  // not over), else the trip happening now or coming up next ----
  const [addPref, setAddPref] = useState(() => { try { return localStorage.getItem('tj.addTrip') || ''; } catch (e) { return ''; } });
  const pickAddTrip = (id) => { setAddPref(id); try { localStorage.setItem('tj.addTrip', id); } catch (e) { /* private mode */ } };
  const prefTrip = trips.find((t) => t.id === addPref && tripStage(t) !== 'past');
  const addTripId = nav.tripId && trips.some((t) => t.id === nav.tripId) ? nav.tripId : prefTrip ? prefTrip.id : currentTrip(trips);

  const openAddFor = (id, mode = 'memory', extra = {}) => {
    setAdd({ mode, tripId: id || addTripId, fromTrip: !!(id || addTripId), ...extra });
  };

  // a PDF, photo, screenshot or pasted text, read on the family server like a forwarded email;
  // with `idea`, saved as inspiration for the Someday board
  const readUpload = async ({ tripId, text, files, name, idea }) => {
    const { data, error } = await supabase.functions.invoke('inbound-email', {
      body: { Subject: name || (idea ? 'Saved idea' : 'Added in the app'), TextBody: text, Attachments: files, TripId: idea ? '' : tripId || '', Someday: !!idea },
    });
    if (error || !data) {
      let msg = 'Could not read that — try again';
      try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* no body */ }
      showToast(msg);
      return false;
    }
    family.syncNow();
    inbox.refresh();
    if (data.someday && data.someday.length) {
      someday.refresh();
      showToast('Saved to Someday: ' + data.someday.join(', '));
      showSomeday(null);
      return true;
    }
    if (idea) { showToast("Couldn't find a place in that — add a few words about it"); return false; }
    if (data.loyalty && data.loyalty.length && !data.tripId) {
      travelers.refresh();
      showToast('Updated ' + data.loyalty.join(', '));
      return true;
    }
    if (data.toSort) { showToast("Not sure which trip — it's waiting under To sort"); go({ tab: 'trips', tripId: null }); return true; }
    if (!data.added) { showToast('No bookings or costs found in that'); return false; }
    showToast(`${data.added} ${data.added === 1 ? 'item' : 'items'} added to ${data.trip || 'the trip'}`);
    // a new trip appears once the sync brings it down
    if (data.tripId) go({ tab: 'trips', tripId: data.tripId });
    return true;
  };

  const noteTitle = (n) => { const f = String(n || '').trim().split(/(?<=[.!?])\s/)[0]; return f.length > 70 ? f.slice(0, 67).replace(/\s+\S*$/, '') + '…' : f; };
  const saveMemory = ({ tripId, title, place, note, photos }) => {
    if (!(title || '').trim() && !(note || '').trim() && photos.length === 0) { showToast('Write what happened first'); return false; }
    const trip = trips.find((t) => t.id === tripId);
    if (!trip) return true;
    const where = (place || trip.place || '').trim();
    const id = newEntryId();
    updateTrip(tripId, (t) => ({
      ...t, days: [...t.days, { id, pos: Date.now(), added: Date.now(), num: t.days.length + 1, date: todayLabel(), title: title || noteTitle(note) || 'A new moment', place: place || t.place, note: note || '', photos: photos.map((s) => ({ src: s, label: '' })) }]
    }));
    showToast('Memory saved to journal');
    if (where) (isHomePlace(where) ? Promise.resolve(homeCoords(home)) : geocode(where)).then((c) => { if (c) setDayCoords(tripId, id, where, c); });
    return true;
  };

  // ---- explore: suggestions for each stop, kept on the trip (explore.js) ----
  const [exploreBusy, setExploreBusy] = useState(() => new Set()); // `${tripId}|${placeKey}`
  const askSuggestions = async (tripId, place, focus) => {
    const k = tripId + '|' + placeKey(place);
    setExploreBusy((s) => new Set(s).add(k));
    try {
      const t = tripsRef.current.find((x) => x.id === tripId);
      const prev = ((t && t.suggestions) || {})[placeKey(place)];
      const { data, error } = await supabase.functions.invoke('inbound-email', {
        body: { Suggest: true, TripId: tripId, Place: place, Focus: focus || '', Have: ((prev && prev.items) || []).map((i) => i.title) },
      });
      if (error || !data || data.error) {
        let msg = (data && data.error) || 'Could not get suggestions — try again';
        try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* no body */ }
        showToast(msg);
        return;
      }
      updateTrip(tripId, (x) => {
        const all = { ...(x.suggestions || {}) };
        all[placeKey(place)] = mergeSuggestions(all[placeKey(place)], data, newEntryId);
        return { ...x, suggestions: all };
      });
    } finally {
      setExploreBusy((s) => { const n = new Set(s); n.delete(k); return n; });
    }
  };
  const setSuggestion = (tripId, place, id, status) => updateTrip(tripId, (x) => {
    const all = { ...(x.suggestions || {}) };
    const cur = all[placeKey(place)];
    if (!cur) return x;
    all[placeKey(place)] = { ...cur, items: cur.items.map((i) => (i.id === id ? { ...i, status } : i)) };
    return { ...x, suggestions: all };
  });
  // a suggestion onto the itinerary, on the stop's first day
  const addSuggestion = (tripId, stop, item) => {
    const base = stop.first;
    updateTrip(tripId, (x) => ({
      ...x,
      days: sortDays([...(x.days || []), {
        id: newEntryId(), date: (base && base.date) || todayLabel(), title: item.title, place: stop.place,
        note: [item.why, [item.when, item.where].filter(Boolean).join(' · ')].filter(Boolean).join('\n'),
        kind: item.kind === 'eat' ? 'Dining' : 'Activity', source: 'suggestion', photos: [],
        pos: base && typeof base.pos === 'number' ? base.pos + 60000 : Date.now(), added: Date.now(),
        ...(base && typeof base.lon === 'number' ? { lon: base.lon, lat: base.lat } : {}),
      }]),
    }));
    setSuggestion(tripId, stop.place, item.id, 'added');
    showToast('Added ' + item.title + ' to the itinerary');
  };

  // many photos at once, filed by when and where each was taken (photos.js)
  const importPhotos = async (tripId, fileList) => {
    const files = [...fileList].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|heic|heif|png)$/i.test(f.name)).slice(0, 150);
    if (!files.length) return;
    if (fileList.length > 150) showToast('Adding the first 150 photos — add the rest in another batch');
    else showToast(`Reading ${files.length} ${files.length === 1 ? 'photo' : 'photos'}…`);
    const items = [];
    for (const f of files) {
      // date and place come from the original file; the resized copy has no EXIF
      let meta = null;
      try { meta = parseExif(await f.slice(0, 256 * 1024).arrayBuffer()); } catch (e) { /* unreadable */ }
      const taken = parsePhotoTime(meta && meta.taken);
      const src = await resizePhoto(f);
      if (!src) continue;
      items.push({ key: photoKey(taken, f.name + '|' + f.size), taken, lat: meta && meta.lat, lon: meta && meta.lon, src });
    }
    if (!tripsRef.current.some((t) => t.id === tripId)) return;
    // a photo taken during another trip goes to that trip, whichever trip it was added from
    const groups = new Map();
    for (const it of items) {
      const id = tripForDay(tripsRef.current, it.taken, tripId);
      groups.set(id, [...(groups.get(id) || []), it]);
    }
    let added = 0;
    const elsewhere = [];
    for (const [id, list] of groups) {
      const trip = tripsRef.current.find((t) => t.id === id);
      const r = placePhotos(trip, list, newEntryId, new Date());
      if (!r.added) continue;
      added += r.added;
      if (id !== tripId) elsewhere.push(`${r.added} to ${trip.title}`);
      updateTrip(id, (t) => ({ ...t, days: sortDays(placePhotos(t, list, newEntryId, new Date()).trip.days) }));
    }
    if (!added) { showToast(items.length ? 'Those photos are already in this trip' : 'Could not read those photos'); return; }
    const undated = items.filter((i) => !i.taken).length;
    showToast(`Added ${added} ${added === 1 ? 'photo' : 'photos'}` + (elsewhere.length ? ` (${elsewhere.join(', ')}, by the date taken)` : '') +
      (undated ? ` — ${undated} had no date and went on today` : ''));
  };

  const saveTrip = ({ title, place, dates, grad, gathering }) => {
    if (!title.trim()) { showToast(gathering ? 'Give your gathering a name' : 'Give your trip a name'); return false; }
    const trip = { id: newTripId(), title: title.trim(), place: place.trim() || (gathering ? 'Home' : ''), dates: dates.trim() || todayLabel(), grad, planning: false, statusLabel: 'My trip', timelineLabel: 'Timeline', members: FAMILY, song: null, days: [], ...(gathering ? { gathering: true } : {}) };
    applyTrips((ts) => {
      const next = [...ts]; const idx = next.findIndex((t) => !t.planning);
      if (idx < 0) next.push(trip); else next.splice(idx, 0, trip);
      return next;
    });
    go({ tab: 'trips', tripId: trip.id, ...(gathering ? { section: 'plan' } : {}) });
    showToast(gathering ? 'Gathering created' : 'Trip created');
    return true;
  };

  const importParsed = (tripId, parsed) => {
    if (!trips.some((t) => t.id === tripId)) { showToast('Pick a trip first'); return false; }
    updateTrip(tripId, (t) => {
      const base = Date.now();
      const days = [...t.days, ...parsed.map((p, i) => ({ id: newEntryId(), pos: base + i, added: base, date: p.date, title: p.title, place: p.place || t.place, note: p.note, photos: [], ...(p.kind ? { kind: p.kind } : {}) }))];
      return { ...t, days: days.map((d, i) => ({ ...d, num: i + 1 })) };
    });
    go({ tab: 'trips', tripId });
    const n = parsed.length;
    showToast(n + (n === 1 ? ' item added' : ' items added'));
    return true;
  };

  // ---- a gathering's plan (gathering.js): the schedule, who's bringing what, who's coming ----
  const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const addPlan = (tripId, item) => {
    if (!String(item.text || '').trim()) return false;
    updateTrip(tripId, (t) => {
      const sp = tripSpan(t);
      const first = sp ? MON3[sp[0].getMonth()] + ' ' + sp[0].getDate() : todayLabel();
      const d = makePlanItem(item, { id: newEntryId(), first, place: t.place, now: Date.now() });
      return { ...t, days: sortDays([...(t.days || []), d]) };
    });
    return true;
  };
  // "I'm in" on a schedule item, as the family member signed in here
  const myName = (() => {
    const m = (family.members || []).find((x) => x.user_id === family.uid);
    const n = (m && m.display_name) || String(family.email || '').split('@')[0].split(/[._-]/)[0];
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : '';
  })();
  // "I'm in" on an event (an idea is a plain vote); someone going who isn't on Who's coming is added to it
  const goPlan = (tripId, id) => updateTrip(tripId, (t) => {
    const guests = guestNames(t.days);
    let joined = false;
    const days = t.days.map((d) => {
      if (d.id !== id) return d;
      if (d.planType !== 'time') return toggleVote(d, myName);
      const next = toggleGoing(d, myName, guests);
      joined = isGoing(next, myName);
      return next;
    });
    if (joined && !guests.some((g) => g.toLowerCase() === myName.toLowerCase())) {
      const sp = tripSpan(t);
      const first = sp ? MON3[sp[0].getMonth()] + ' ' + sp[0].getDate() : todayLabel();
      days.push(makePlanItem({ planType: 'coming', text: myName }, { id: newEntryId(), first, place: t.place, now: Date.now() }));
    }
    return { ...t, days: sortDays(days) };
  });
  const editPlan = (tripId, id, changes) => updateTrip(tripId, (t) => ({ ...t, days: t.days.map((d) => (d.id === id ? { ...editPlanItem(d, changes), changed: Date.now() } : d)) }));
  const schedulePlan = (tripId, id, time, day) => { updateTrip(tripId, (t) => ({ ...t, days: t.days.map((d) => (d.id === id ? { ...scheduleIdea(d, time, day), changed: Date.now() } : d)) })); showToast('On the schedule'); };
  // running late: this item and the rest of its day move back
  const shiftPlan = (tripId, id, minutes) => updateTrip(tripId, (t) => {
    const moved = new Map(shiftFrom(t.days, id, minutes).map((d) => [d.id, { ...d, changed: Date.now() }]));
    return { ...t, days: t.days.map((d) => moved.get(d.id) || d) };
  });
  const removePlan = (tripId, id) => updateTrip(tripId, (t) => ({ ...t, days: sortDays(t.days.filter((d) => d.id !== id)) }));

  const deleteEntry = (tripId, idx) => {
    if (!window.confirm('Delete this memory?')) return;
    updateTrip(tripId, (t) => ({ ...t, days: t.days.filter((_, i) => i !== idx).map((d, i) => ({ ...d, num: i + 1 })) }));
    showToast('Memory removed');
  };

  // one photo out of a memory; a photos-only memory left empty goes with it
  const deletePhoto = (tripId, idx, pi) => {
    if (!window.confirm('Remove this photo?')) return;
    updateTrip(tripId, (t) => ({
      ...t,
      days: t.days.map((d, i) => (i === idx ? { ...d, photos: (d.photos || []).filter((_, j) => j !== pi) } : d))
        .filter((d) => !(d.source === 'photos' && !(d.photos || []).length && !(d.note || '').trim()))
        .map((d, i) => ({ ...d, num: i + 1 })),
    }));
    showToast('Photo removed');
  };

  // the photo that stands for the trip: its page header, its card, the portal (lib/cover.js)
  const setTripCover = (tripId, dayId, pi) => {
    updateTrip(tripId, (t) => ({ ...t, cover: coverRef(dayId, pi) }));
    showToast('Trip cover set');
  };

  // a photo's caption (its label): shown under it everywhere, in the photo book and the portal
  const setPhotoCaption = (tripId, dayId, pi, text) => {
    updateTrip(tripId, (t) => ({
      ...t,
      days: t.days.map((x) => (x.id === dayId ? { ...x, photos: (x.photos || []).map((p, j) => (j === pi ? { ...p, label: text } : p)) } : x)),
    }));
    showToast(text ? 'Caption saved' : 'Caption removed');
  };

  // one photo from a memory in one trip to another trip, filed there by the day it was taken
  const movePhoto = (fromId, dayId, pi, toId) => {
    const from = tripsRef.current.find((t) => t.id === fromId);
    const to = tripsRef.current.find((t) => t.id === toId);
    const d = from && (from.days || []).find((x) => x.id === dayId);
    const ph = d && (d.photos || [])[pi];
    if (!ph || !to) return;
    const { taken, key, ...rest } = ph;
    const span = tripSpan(to);
    const item = { ...rest, key: key || photoKey(taken ? new Date(taken) : null, rest.src || rest.path || String(Date.now())), taken: taken ? new Date(taken) : null };
    updateTrip(fromId, (t) => ({
      ...t,
      days: t.days.map((x) => (x.id === dayId ? { ...x, photos: (x.photos || []).filter((_, j) => j !== pi) } : x))
        .filter((x) => !(x.source === 'photos' && !(x.photos || []).length && !(x.note || '').trim()))
        .map((x, i) => ({ ...x, num: i + 1 })),
    }));
    updateTrip(toId, (t) => ({ ...t, days: sortDays(placePhotos(t, [item], newEntryId, span ? span[0] : new Date()).trip.days) }));
    showToast('Photo moved to ' + to.title);
  };

  const addCost = (tripId, c) => {
    const pos = c.date ? new Date(c.date + 'T12:00:00').getTime() : Date.now();
    const cost = { id: 'cost-' + newEntryId(), type: 'cost', ...c, confirmation: '', note: '', source: 'manual', pos, added: Date.now() };
    updateTrip(tripId, (t) => ({ ...t, costs: [...(t.costs || []), cost].sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0)) }));
    showToast('Cost added');
  };

  // an amount that was due (an authorization, a balance) has been charged
  const markPaid = (tripId, costId) => {
    const today = new Date().toISOString().slice(0, 10);
    updateTrip(tripId, (t) => ({
      ...t,
      costs: (t.costs || []).map((c) => (c.id === costId
        ? { ...c, status: 'paid', date: today, note: [c.note, 'Marked paid ' + todayLabel()].filter(Boolean).join(' · '), edited: true }
        : c)),
    }));
    showToast('Marked paid');
  };

  const editCost = (tripId, costId, fields) => {
    const pos = fields.date ? new Date(fields.date + 'T12:00:00').getTime() : undefined;
    updateTrip(tripId, (t) => ({
      ...t,
      // `edited`: later emails about the same item leave it as corrected here
      costs: (t.costs || []).map((c) => (c.id === costId ? { ...c, ...fields, ...(pos ? { pos } : {}), edited: true } : c)).sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0)),
    }));
    showToast('Cost updated');
  };

  const deleteCost = (tripId, costId) => {
    if (!window.confirm('Remove this cost?')) return;
    updateTrip(tripId, (t) => ({ ...t, costs: (t.costs || []).filter((c) => c.id !== costId) }));
    showToast('Cost removed');
  };

  const deleteTrip = (id) => {
    const gone = trips.find((t) => t.id === id) || {};
    const what = gone.gathering ? 'gathering' : 'trip';
    if (!window.confirm(`Delete this whole ${what} and everything in it (plan, photos, notes)? This cannot be undone.`)) return false;
    const rest = trips.filter((t) => t.id !== id);
    applyTrips(rest);
    // a trip planned from Someday that isn't happening: its ideas go back on the board
    if ((trips.find((t) => t.id === id) || {}).source === 'someday') someday.reopen(id);
    if (mapSel.tripId === id) setMapSel({ tripId: 'all', stop: 0 });
    go({ tab: 'trips', tripId: null });
    showToast(gone.gathering ? 'Gathering deleted' : 'Trip deleted');
    return true;
  };

  // everything in one trip moved into another trip or a gathering (an email that made a trip of its
  // own, like tickets for a gathering); its emails move too, so they show under Documents there
  const moveTripInto = (fromId, toId) => {
    const from = trips.find((t) => t.id === fromId), to = trips.find((t) => t.id === toId);
    if (!from || !to) return;
    if (!window.confirm(`Move everything in "${from.title}" into "${to.title}"? "${from.title}" will be removed.`)) return;
    applyTrips((ts) => mergeTrip(ts, fromId, toId));
    const hid = family.household && family.household.id;
    if (supabase && hid) {
      supabase.from('inbound_emails').update({ trip_id: toId, trip_title: to.title || '' }).eq('household_id', hid).eq('trip_id', fromId).then(() => {});
      supabase.from('inbox_items').update({ trip_id: toId }).eq('household_id', hid).eq('trip_id', fromId).then(() => {});
    }
    if (mapSel.tripId === fromId) setMapSel({ tripId: 'all', stop: 0 });
    setEditTripId(null);
    go({ tab: 'trips', tripId: toId, view: null });
    showToast('Moved into ' + (to.title || 'the trip'));
  };

  // one item (tickets, a booking) into another trip or gathering; a trip an email made just for it
  // goes away once it's empty, and that email follows the item to Documents there
  const moveEntryTo = (fromId, entryId, toId) => {
    const from = trips.find((t) => t.id === fromId), to = trips.find((t) => t.id === toId);
    const entry = from && (from.days || []).find((d) => d.id === entryId);
    if (!entry || !to || fromId === toId) return;
    const next = moveEntry(trips, fromId, entryId, toId);
    const gone = !next.some((t) => t.id === fromId);
    applyTrips((ts) => moveEntry(ts, fromId, entryId, toId));
    const hid = family.household && family.household.id;
    if (gone && supabase && hid) {
      supabase.from('inbound_emails').update({ trip_id: toId, trip_title: to.title || '' }).eq('household_id', hid).eq('trip_id', fromId).then(() => {});
      supabase.from('inbox_items').update({ trip_id: toId }).eq('household_id', hid).eq('trip_id', fromId).then(() => {});
    }
    if (gone) { if (mapSel.tripId === fromId) setMapSel({ tripId: 'all', stop: 0 }); go({ tab: 'trips', tripId: toId, view: null }); }
    showToast(`Moved ${entry.title || 'it'} to ${to.title || 'the trip'}`);
  };
  // something dragged onto a trip or gathering in the sidebar
  const dropOnTrip = (toId, p) => {
    if (!p || p.tripId === toId) return;
    if (p.type === 'entry') moveEntryTo(p.tripId, p.entryId, toId);
    else if (p.type === 'trip') moveTripInto(p.tripId, toId);
  };

  // a possible trip that isn't happening yet: back on the Someday board instead of deleted. One planned
  // from Someday gets its own ideas back; any other (an idea from an email) is saved as a new idea.
  const backToSomeday = async (id) => {
    const t = trips.find((x) => x.id === id);
    if (!t) return;
    if (!window.confirm(`Put ${t.title} back on Someday? The possible trip goes away and the idea waits on the Someday board.`)) return;
    if (t.source !== 'someday') {
      const when = t.dates && !/to be decided/i.test(t.dates) ? t.dates : '';
      const notes = (t.days || []).map((d) => (d.note || '').trim()).filter(Boolean).slice(0, 5);
      const text = [t.place || t.title, t.place && t.title !== t.place ? 'Trip idea: ' + t.title : '', when && 'When: ' + when,
        t.companions && 'With ' + t.companions, ...notes].filter(Boolean).join('\n');
      const ok = await readUpload({ text, files: [], name: t.title, idea: true });
      if (!ok) return; // couldn't save the idea: keep the trip
    }
    applyTrips((ts) => ts.filter((x) => x.id !== id));
    if (mapSel.tripId === id) setMapSel({ tripId: 'all', stop: 0 });
    if (t.source === 'someday') {
      await someday.reopen(id);
      showSomeday(null);
      showToast(t.title + ' is back on Someday');
    }
  };

  const shareTrip = async (t) => {
    const lines = [t.title, [t.place, t.dates].filter(Boolean).join(' · '), ''];
    if (t.gathering) {
      // a gathering: its plan, list by list
      const l = planLists(t);
      for (const [k, title] of PLAN_SECTIONS) if (l[k].length) lines.push(title, ...l[k].map((d) => '• ' + planLine(d)), '');
    } else t.days.forEach((d) => lines.push(`${d.date} — ${d.title}${d.place ? ' (' + d.place + ')' : ''}`));
    const text = lines.join('\n');
    if (navigator.share) {
      try { await navigator.share({ title: t.title, text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    showToast((await copyText(text)) ? 'Trip summary copied' : 'Sharing not available');
  };

  // the trip link: fellow travelers open it without signing in to see the plan and add photos and
  // notes (screens/GuestTrip.jsx). A new token or none ends every copy of the old link.
  const tripLink = (t) => `${window.location.origin}${import.meta.env.BASE_URL}?t=${t.shareToken}`;
  const makeTripLink = (id) => {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
    updateTrip(id, (t) => ({ ...t, shareToken: token }));
    showToast('Trip link ready — tap Send link');
  };
  const sendTripLink = async (t) => {
    const url = tripLink(t);
    const text = `${t.title}: see the plan and add your photos and notes from the trip`;
    if (navigator.share) {
      try { await navigator.share({ title: t.title, text, url }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    showToast((await copyText(url)) ? 'Trip link copied' : 'Could not copy the link');
  };
  const stopTripLink = (id) => {
    if (!window.confirm('Turn off the trip link? Anyone using it will lose access. Their photos and notes stay in the trip.')) return;
    updateTrip(id, (t) => { const { shareToken, ...rest } = t; return rest; }); // eslint-disable-line no-unused-vars
    showToast('Trip link turned off');
  };

  const writeSong = async (id) => {
    const t = trips.find((x) => x.id === id);
    if (!t) return;
    if ((t.days || []).length < 2) { showToast('Add a couple of memories first'); return; }
    stopSong(); audio.current = null;
    setSongBusy(id);
    const finish = (s) => {
      // keep any attached audio; new lyrics replace the old ones
      updateTrip(id, (x) => ({ ...x, song: { ...s, audio: x.song && x.song.audio, audioPath: x.song && x.song.audioPath, audioName: x.song && x.song.audioName, audioDur: x.song && x.song.audioDur } }));
      setSongBusy(null);
      setSong({ playing: false, progress: 0, lyricsOpen: true, audioDur: 0 });
      showToast(s.title + ' is ready');
    };
    // Signed in and online: Claude writes it on the family server. Otherwise the on-device writer.
    if (!supabase || !family.session || !navigator.onLine) { setTimeout(() => finish(composeSong(t)), 700); return; }
    const trip = { title: t.title, place: t.place, dates: t.dates, days: t.days.map((d) => ({ date: d.date, title: d.title, place: d.place, note: d.note })) };
    const { data, error } = await supabase.functions.invoke('write-song', { body: { trip } });
    if (error || !data || !Array.isArray(data.lines)) {
      let msg = 'The songwriter is unavailable';
      try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* no body */ }
      setSongBusy(null);
      showToast(msg);
      return;
    }
    finish({ title: data.title, mood: data.mood, lines: data.lines, duration: Math.max(20, Math.min(60, data.lines.length * 4)) });
  };

  const sendToSuno = async (t) => {
    if (!t.song || !t.song.lines.length) { showToast('Write the song first'); return; }
    const ok = await copyText(sunoText(t.song));
    showToast(ok ? 'Lyrics copied — paste into Suno' : 'Could not copy the lyrics');
    try { window.open('https://suno.com/create', '_blank', 'noopener'); } catch (e) { /* ignore */ }
  };

  const attachAudio = async (id, file) => {
    if (!file) return;
    if (file.size > 24 * 1024 * 1024) { showToast('That file is too large (24MB max)'); return; }
    setAudioBusy(true);
    try {
      const dataUrl = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error);
        fr.readAsDataURL(file);
      });
      // probe the real duration now so the total-time label is right before first play
      const realDur = await new Promise((res) => {
        const probe = new Audio(); probe.preload = 'metadata';
        let settled = false;
        const done = (v) => { if (settled) return; settled = true; probe.onloadedmetadata = probe.onerror = null; res(v); };
        probe.onloadedmetadata = () => done(isFinite(probe.duration) && probe.duration > 0 ? probe.duration : 0);
        probe.onerror = () => done(0);
        setTimeout(() => done(0), 6000);
        probe.src = dataUrl;
      });
      updateTrip(id, (x) => ({ ...x, song: { ...(x.song || { title: x.title + ' Song', mood: 'From Suno', lines: [], duration: 180 }), audio: dataUrl, audioPath: undefined, audioName: file.name, audioDur: realDur || null } }));
      stopSong(); audio.current = null;
      setSong((s) => ({ ...s, playing: false, progress: 0, audioDur: realDur || 0 }));
      showToast('Audio added — press play');
    } catch (err) {
      showToast('Could not read that file');
    } finally { setAudioBusy(false); }
  };

  const removeAudio = (id) => {
    updateTrip(id, (x) => (x.song ? { ...x, song: { ...x.song, audio: null, audioPath: undefined, audioName: null, audioDur: null } } : x));
    stopSong(); audio.current = null;
    setSong((s) => ({ ...s, playing: false, progress: 0, audioDur: 0 }));
    showToast('Audio removed');
  };

  const saveHome = (draft) => {
    const h = (draft || '').trim();
    setHome({ home: h, homeLon: null, homeLat: null });
    showToast(h ? 'Home address saved' : 'Home address cleared');
    if (h) geocode(h).then((c) => { if (c) setHome((cur) => (cur.home === h ? { ...cur, homeLon: c[0], homeLat: c[1] } : cur)); });
  };

  // stop timers on unmount
  useEffect(() => () => { stopSong(); clearTimeout(toastT.current); }, [stopSong]);

  if (!loaded) {
    return (
      <div className="app">
        <div className="loading"><div className="spinner" /><div>Loading your journal…</div></div>
      </div>
    );
  }

  // not signed in: the cover page. A saved session (including offline) goes straight to the journal.
  if (family.available && !family.session) {
    if (!family.checked) return <div className="app"><div className="loading"><div className="spinner" /></div></div>;
    return <Welcome family={family} />;
  }

  const trip = trips.find((t) => t.id === nav.tripId);
  const bookTrip = trips.find((t) => t.id === nav.bookId);
  const screen = bookTrip ? 'book' : nav.tab === 'trips' ? (trip ? 'detail' : 'list') : nav.tab;

  return (
    <>
      <div className="app">
        <div className="scroller" ref={scroller}>
          {screen === 'list' && (
            <TripsHome trips={trips} onOpen={(id) => go({ tab: 'trips', tripId: id })} onNewTrip={() => openAddFor(null, 'trip')} onNewGathering={() => openAddFor(null, 'trip', { gathering: true })}
              family={family} onFamily={() => setFamilyOpen(true)} toSort={inbox.items.length} onSort={() => setSortOpen(true)}
              someday={family.household ? someday.groups : null} address={forwardingAddress(family.household)}
              onSaveIdea={() => openAddFor(null, 'idea')} onPlanPlace={planPlace} onRemoveIdea={removeIdea}
              unread={family.household ? bellCount : null} onBell={() => setBellOpen(true)}
              view={nav.view} ideaPlace={nav.ideaPlace} onSomeday={showSomeday} onHome={() => go({ view: null, ideaPlace: null })} />
          )}
          {screen === 'detail' && (
            <TripDetail
              key={trip.id + (nav.section || '')} initialTab={nav.section}
              trip={trip} song={song} songBusy={songBusy === trip.id} audioBusy={audioBusy}
              household={family.household} inbox={forwardingAddress(family.household)} toast={showToast}
              followers={followers}
              onFollowers={(patch) => updateTrip(trip.id, (t) => ({ ...t, ...patch }))}
              onAnnounce={(what) => { window.location.href = announceEmail(trip, what, followers.emails, family.household && family.household.name); }}
              onManageFollowers={() => setFamilyOpen(true)}
              onPreviewFollowers={() => setFollowPreview(true)}
              travelers={travelers.list} home={home} onTravelers={() => go({ tab: 'travelers', tripId: null })}
              onAddCost={(c) => addCost(trip.id, c)}
              onUpload={() => openAddFor(trip.id, 'import')}
              onEditTrip={() => setEditTripId(trip.id)}
              onBackToSomeday={family.household ? () => backToSomeday(trip.id) : null}
              onConfirmTrip={() => { updateTrip(trip.id, (t) => ({ ...t, possible: false, planning: true, statusLabel: 'Planning' })); showToast("It's on — moved to your trips"); }}
              onBack={() => go({ tripId: null })}
              onShare={() => shareTrip(trip)}
              onMakeLink={() => makeTripLink(trip.id)}
              onSendLink={() => sendTripLink(trip)}
              onPickGuests={family.household ? () => setContactsOpen({ mode: 'guests', tripId: trip.id }) : null}
              onSendUpdate={family.household && trip.gathering && trip.shareToken ? () => setContactsOpen({ mode: 'guests', tripId: trip.id, update: true }) : null}
              tripLink={trip.shareToken ? tripLink(trip) : ''}
              onCopyLink={async () => showToast((await copyText(tripLink(trip))) ? 'Trip link copied' : 'Could not copy — press and hold the link instead')}
              onStopLink={() => stopTripLink(trip.id)}
              onBook={() => go({ bookId: trip.id })}
              onAdd={() => openAddFor(trip.id)}
              onAddPhotos={(files) => importPhotos(trip.id, files)}
              canExplore={!!(supabase && family.household)}
              exploreBusy={new Set([...exploreBusy].filter((k) => k.startsWith(trip.id + '|')).map((k) => k.slice(trip.id.length + 1)))}
              onAskSuggestions={(place, focus) => askSuggestions(trip.id, place, focus)}
              onAddSuggestion={(stop, item) => addSuggestion(trip.id, stop, item)}
              onDismissSuggestion={(place, id) => setSuggestion(trip.id, place, id, 'dismissed')}
              onDeleteEntry={(i) => deleteEntry(trip.id, i)}
              others={trips.filter((t) => t.id !== trip.id)}
              onMoveEntry={(entryId, toId) => moveEntryTo(trip.id, entryId, toId)}
              onAddPlan={(item) => addPlan(trip.id, item)}
              onEditPlan={(id, changes) => editPlan(trip.id, id, changes)}
              onRemovePlan={(id) => removePlan(trip.id, id)}
              onSchedulePlan={(id, time, day) => schedulePlan(trip.id, id, time, day)}
              onGoPlan={(id) => goPlan(trip.id, id)} myName={myName}
              onShiftPlan={(id, minutes) => shiftPlan(trip.id, id, minutes)}
              onDeletePhoto={(i, pi) => deletePhoto(trip.id, i, pi)}
              onSetCover={(dayId, pi) => setTripCover(trip.id, dayId, pi)}
              onPhotoCaption={(i, pi, text) => trip.days[i] && setPhotoCaption(trip.id, trip.days[i].id, pi, text)}
              onDeleteCost={(cid) => deleteCost(trip.id, cid)}
              onMarkPaid={(cid) => markPaid(trip.id, cid)}
              onEditCost={(cid, f) => editCost(trip.id, cid, f)}
              onDeleteTrip={() => deleteTrip(trip.id)}
              onWriteSong={() => writeSong(trip.id)}
              onToggleSong={toggleSong}
              onToggleLyrics={() => setSong((s) => ({ ...s, lyricsOpen: !s.lyricsOpen }))}
              onSendToSuno={() => sendToSuno(trip)}
              onPickAudio={(f) => attachAudio(trip.id, f)}
              onRemoveAudio={() => removeAudio(trip.id)}
            />
          )}
          {screen === 'book' && (
            <PhotoBook trip={bookTrip} family={family} toast={showToast}
              onClose={() => go({ bookId: null })}
              onSave={(book) => updateTrip(bookTrip.id, (t) => ({ ...t, book }))} />
          )}
          {screen === 'map' && (
            <MapView
              trips={trips} home={home} sel={mapSel}
              someday={family.household ? someday.groups : []} onSomeday={showSomeday}
              onSelectTrip={(id) => setMapSel({ tripId: id, stop: 0 })}
              onSelectStop={(i) => setMapSel((m) => ({ ...m, stop: i }))}
              onSaveHome={saveHome}
            />
          )}
          {screen === 'albums' && (
            <Albums trips={trips} filter={albumFilter} onFilter={setAlbumFilter} onMove={movePhoto} onCaption={setPhotoCaption} onCover={setTripCover} />
          )}
          {screen === 'travelers' && (
            <Travelers list={travelers.list} signedIn={!!(supabase && family.household)} toast={showToast}
              onSave={travelers.save} onAdd={travelers.add} onRemove={travelers.remove}
              onAddScan={travelers.addScan} onRemoveScan={travelers.removeScan} />
          )}
        </div>

        <TopBar
          tab={nav.tab}
          crumb={bookTrip ? bookTrip.title + ' · Photo book' : trip && nav.tab === 'trips' ? trip.title : { trips: nav.view === 'someday' ? 'Someday ideas' + (nav.ideaPlace ? ' · ' + nav.ideaPlace : '') : 'Up next', map: 'Every trip on the map', albums: 'All photos', travelers: 'Documents & loyalty' }[nav.tab]}
          onTrips={() => go({ tab: 'trips', tripId: null, view: null })}
          onMap={() => go({ tab: 'map' })}
          onAlbums={() => go({ tab: 'albums' })}
          onTravelers={() => go({ tab: 'travelers' })}
          onAdd={() => openAddFor(nav.tripId)}
          attention={family.household ? attn : null} newCount={activity.unread || 0} onBell={(kind) => setBellOpen(kind)}
          family={family} onFamily={() => setFamilyOpen(true)}
        />

        <Sidebar
          tab={nav.tab} trips={trips} tripId={nav.tripId}
          onNewTrip={() => openAddFor(null, 'trip')}
          onNewGathering={() => openAddFor(null, 'trip', { gathering: true })}
          onOpenTrip={(id) => go({ tab: 'trips', tripId: id })}
          onDropOn={dropOnTrip}
          someday={family.household ? someday.groups : []} onSomeday={showSomeday}
        />

        <TabBar
          tab={nav.tab}
          onTrips={() => go({ tab: 'trips', tripId: null, view: null })}
          onMap={() => go({ tab: 'map' })}
          onAlbums={() => go({ tab: 'albums' })}
          onTravelers={() => go({ tab: 'travelers' })}
          onAdd={() => openAddFor(nav.tripId)}
          capture={trips.length ? {
            trip: trips.find((t) => t.id === addTripId), trips, fixed: !!(nav.tripId && trips.some((t) => t.id === nav.tripId)),
            onPick: pickAddTrip,
            onPhotos: (files) => importPhotos(addTripId, files),
            onDictate: () => openAddFor(addTripId, 'memory', { dictate: true }),
          } : null}
        />

        {toast && <div className="toast" role="status">{toast}</div>}

        {updateReady && (
          <button className="update-pill press" onClick={applyUpdate}>
            <span className="update-dot" />New version ready<span className="update-go">Update</span>
          </button>
        )}

        {add && (
          <AddSheet
            initial={add} trips={trips} home={home}
            onClose={() => setAdd(null)}
            registerStopDictation={(fn) => { stopDictationRef.current = fn; }}
            resizePhoto={resizePhoto}
            onSaveMemory={(m) => { if (saveMemory(m)) setAdd(null); }}
            onAddPhotos={(id, files) => { setAdd(null); importPhotos(id, files); }}
            onSaveTrip={(t) => { if (saveTrip(t)) setAdd(null); }}
            onImport={(id, parsed) => { if (importParsed(id, parsed)) setAdd(null); }}
            onReadUpload={readUpload} canRead={!!(supabase && family.household)}
            toast={showToast}
          />
        )}

        {bellOpen && (
          <BellPanel activity={activity} attention={attn} only={bellOpen === true ? null : bellOpen} onClose={() => setBellOpen(false)}
            onOpenTrip={(id) => go({ tab: 'trips', tripId: id })} onSort={() => setSortOpen(true)}
            onOpenItem={(o) => (o.sort ? setSortOpen(true) : go({ tab: 'trips', tripId: o.tripId, view: null, section: o.section || null }))} />
        )}
        {familyOpen && <FamilySheet family={family} followers={followers} contactCount={contacts.list.length} onContacts={(mode) => setContactsOpen({ mode })} onSaveContact={(c) => contacts.save(c)} onPreview={() => { setFamilyOpen(false); setFollowPreview(true); }} onClose={() => setFamilyOpen(false)} toast={showToast} />}
        {editTripId && trips.some((t) => t.id === editTripId) && (
          <TripEditSheet trip={trips.find((t) => t.id === editTripId)} home={home} onClose={() => setEditTripId(null)}
            others={trips.filter((t) => t.id !== editTripId)} onMoveInto={(toId) => moveTripInto(editTripId, toId)}
            onDelete={() => { if (deleteTrip(editTripId)) setEditTripId(null); }}
            onSave={({ title, place, from, dates, grad, gathering, renames }) => {
              updateTrip(editTripId, (t0) => {
                const t = renamePlaces(t0, renames);
                const { gathering: _g, ...rest } = t; // eslint-disable-line no-unused-vars
                return { ...rest, title, place: place || (gathering ? 'Home' : ''), from: gathering ? from : (t.from || ''), dates, grad, ...(gathering ? { gathering: true } : {}) };
              });
              setEditTripId(null);
              showToast('Saved');
              if (renames && Object.keys(renames).length) setTimeout(locateMissing, 500); // pin the renamed places
            }} />
        )}
        {contactsOpen && (() => {
          const t = contactsOpen.tripId ? trips.find((x) => x.id === contactsOpen.tripId) : null;
          return <ContactsSheet mode={contactsOpen.mode} contacts={contacts} followers={followers} toast={showToast}
            trip={t} link={t && t.shareToken ? tripLink(t) : ''} gathering={!!(t && t.gathering)} update={!!contactsOpen.update}
            onSent={t ? (ids) => updateTrip(t.id, (x) => ({ ...x, guestIds: [...new Set([...(x.guestIds || []), ...ids])], updateSentAt: Date.now() })) : null}
            onTexted={t ? (ids) => updateTrip(t.id, (x) => ({ ...x, textedAt: { ...(x.textedAt || {}), ...Object.fromEntries(ids.map((id) => [id, Date.now()])) } })) : null}
            onTextRound={t ? () => updateTrip(t.id, (x) => ({ ...x, textRoundAt: Date.now() })) : null}
            onClose={() => setContactsOpen(null)} />;
        })()}
        {followPreview && <Portal preview onClose={() => { setFollowPreview(false); followers.reload(); }} />}
        {sortOpen && (
          <SortSheet items={inbox.items} trips={trips} onFile={fileInboxItem} onDismiss={dismissInboxItem} onClose={closeSort} />
        )}
      </div>
    </>
  );
}
