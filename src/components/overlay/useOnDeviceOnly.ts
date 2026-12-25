import { useEffect, useState } from 'react';

/** "Keep everything on this computer" is on (main: services/onDevice). False until main has said so. */
export function useOnDeviceOnly(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    const api = window.electronAPI;
    let live = true;
    let heard = false;
    const off = api?.onOnDeviceChanged?.((state) => { heard = true; setEnabled(state?.enabled === true); });
    api?.onDeviceEnabled?.()
      .then((on) => { if (live && !heard) setEnabled(on === true); })
      .catch(() => { /* the pill stays hidden */ });
    return () => { live = false; off?.(); };
  }, []);
  return enabled;
}
