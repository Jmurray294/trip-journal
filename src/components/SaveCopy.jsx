import { useState } from 'react';
import { src } from '../lib/derive.js';
import { ensureMedia } from '../lib/media.js';
import { buildCopy } from '../lib/tripCopy.js';

async function getBlob(x) {
  const url = x.audio || (x.src ? src(x.src) : await ensureMedia(x.path || x.audioPath));
  if (!url) return null;
  const r = await fetch(url);
  return r.ok ? r.blob() : null;
}

// "Save a copy for the family site": one zip with the photos, notes, plan and song, to add under Trips there
export default function SaveCopy({ trip }) {
  const [say, setSay] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setSay('Getting the photos…');
    try {
      const { default: JSZip } = await import('jszip');
      const { zip, missed } = await buildCopy(trip, { JSZip, getBlob, onProgress: (n, of) => setSay(`Getting the photos… ${n} of ${of}`) });
      setSay('Putting it in one file…');
      const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob', compression: 'STORE' }));
      const a = document.createElement('a');
      a.href = url; a.download = `${String(trip.title || 'Trip').replace(/[^\w\- ]+/g, '').trim() || 'Trip'} - family copy.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setSay(missed ? `Saved, but ${missed} ${missed === 1 ? 'file' : 'files'} couldn’t be read. Check your internet and save it again to get everything.` : 'Saved to your Downloads. On the family site, go to Trips, then Add a trip, and choose this file.');
    } catch {
      setSay('That didn’t work. Check your internet and try again.');
    } finally { setBusy(false); }
  };
  return (
    <div style={{ marginTop: 12 }}>
      <button className="btn-secondary press" style={{ marginTop: 0 }} disabled={busy} onClick={save}>Save a copy for the family site</button>
      <div className="share-row-sub" role="status" style={{ marginTop: 6 }}>{say || 'Photos, notes and song in one file. Costs, bookings and addresses are left out.'}</div>
    </div>
  );
}
