'use client';
// On a phone registered for presence (People → "Use this phone"), keep the
// registration pointing at the phone's current Wi-Fi address. Phones may
// switch to a new private MAC (rotation, "forget network", a reset); the app
// knows its own IP, the Wi-Fi watcher knows which MAC answers there, and the
// server follows the change. Runs when the app opens and when it comes back
// to the foreground, at most every few minutes.

import { useEffect } from 'react';
import { refreshThisPhone, setThisPhonePerson, thisPhonePerson } from '@nexora/ui/lib/automations';
import { localLanIp } from '@/lib/lanIp';

const MIN_GAP_MS = 5 * 60_000;

export default function PresenceSync() {
  useEffect(() => {
    let last = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const sync = async (again = true) => {
      const person = thisPhonePerson();
      if (!person || Date.now() - last < MIN_GAP_MS) return;
      const ip = await localLanIp();
      if (!ip) return; // not on a Wi-Fi: nothing to learn
      last = Date.now();
      try {
        const r = await refreshThisPhone(person, ip);
        // Not seen yet: the server asked the watcher to look; ask once more.
        if (!r.found && again) {
          retry = setTimeout(() => { last = 0; sync(false); }, 10_000);
        }
      } catch (e) {
        // Removed on another device, or not this account's phone to follow
        // (a member only follows their own): stop. Otherwise (signed out,
        // offline) try again next time.
        const status = (e as { response?: { status?: number } }).response?.status;
        if (status === 404 || status === 403) setThisPhonePerson(null);
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    const first = setTimeout(sync, 4000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(first);
      if (retry) clearTimeout(retry);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return null;
}
