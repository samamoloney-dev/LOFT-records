// Saves the cabin attendant records this person can see onto the phone, so they
// open in the air. Everything fetched goes through the api client, which keeps
// a copy of each answer (see offline.js).
import { api } from '../api/client';
import { markPrepared } from './offline';

const MAX_TRAINEES = 60;
let running = null;

export function prepareOffline() {
  if (running) return running;
  running = (async () => {
    if (navigator.onLine === false) return false;
    await api.get('/api/users/roster').catch(() => {});
    const trainees = await api.get('/api/trainees');
    const cabin = trainees.filter((t) => t.type === 'CABIN_ATTENDANT' && !t.archived).slice(0, MAX_TRAINEES);
    let ok = true;
    for (let i = 0; i < cabin.length; i += 3) {
      const results = await Promise.allSettled(cabin.slice(i, i + 3).flatMap((t) => [
        api.get(`/api/trainees/${t.id}`),
        api.get(`/api/flights?traineeId=${t.id}`),
        api.get(`/api/ca-training/trainee/${t.id}`),
      ]));
      if (results.some((r) => r.status === 'rejected')) ok = false;
    }
    if (ok) markPrepared(cabin.length);
    return ok;
  })().catch(() => false).finally(() => { running = null; });
  return running;
}
