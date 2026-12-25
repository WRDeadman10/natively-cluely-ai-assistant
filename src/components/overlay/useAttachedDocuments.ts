import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { documentErrorText, MAX_ATTACHED_DOCUMENTS, returnToTray } from '../../lib/overlayDocuments.mjs';

export interface AttachedDocument {
  id: string;
  name: string;
  /** Main is still reading it; the id is a stand-in until it is done. */
  reading?: true;
  /** The privacy setting keeps it from the selected cloud model: no answer uses it up, so it must not hold hands-free answers back. */
  withheld?: true;
}

/** How long a send waits for a file that is still being read. */
const READ_WAIT_MS = 5_000;
const NOTICE_MS = 15_000;

/**
 * The documents dropped on the overlay for the next question. They go with one
 * answer (`take`) and are gone once it is finished; an answer that failed, was
 * stopped or did not read them gives them back (`settle`). Main decides which,
 * so every answer path settles the same way.
 */
export function useAttachedDocuments(t: (key: string) => string) {
  const [documents, setDocuments] = useState<AttachedDocument[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  // Read by listeners registered once, and by a send in the same tick as a drop.
  const tray = useRef<AttachedDocument[]>([]);
  const reads = useRef(new Set<Promise<void>>());
  // With an answer now. Emptied by `clear`, so an old answer puts nothing back on a new meeting's tray.
  const away = useRef(new Set<string>());
  const tRef = useRef(t);
  tRef.current = t;

  const put = useCallback((next: AttachedDocument[]) => {
    tray.current = next;
    setDocuments(next);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const forget = useCallback((ids: string[]) => {
    if (ids.length) void window.electronAPI?.releaseDocuments?.(ids).catch(() => {});
  }, []);

  const attach = useCallback((files: File[]) => {
    const read = window.electronAPI?.attachDocument;
    if (!files.length || !read) return;
    const say = tRef.current;
    const room = Math.max(0, MAX_ATTACHED_DOCUMENTS - tray.current.length);
    // Several files can each have something to say: one line each.
    const lines: string[] = files.length > room ? [say('You can attach 3 documents at most. Remove one to add another.')] : [];
    setNotice(lines.length ? lines.join('\n') : null);
    const tell = (line: string) => { lines.push(line); setNotice(lines.join('\n')); };

    for (const file of files.slice(0, room)) {
      const standIn: AttachedDocument = { id: `reading-${crypto.randomUUID()}`, name: file.name, reading: true };
      put([...tray.current, standIn]);
      const stillWanted = () => tray.current.some((d) => d.id === standIn.id);
      const drop = () => put(tray.current.filter((d) => d.id !== standIn.id));
      const reading = (async () => read(file))().then((result) => {
        if (!result?.success) {
          if (stillWanted()) tell(`${file.name} ${say(documentErrorText(result?.error))}`);
          drop();
          return;
        }
        const { document, staysHere } = result;
        // Removed while it was being read.
        if (!stillWanted()) { forget([document.id]); return; }
        put(tray.current.map((d) => (d.id === standIn.id ? { id: document.id, name: document.name, ...(staysHere ? { withheld: true as const } : {}) } : d)));
        if (document.pagesWithoutText) tell(`${document.name}: ${document.pagesWithoutText} ${say('pages have no text and were skipped. They look scanned.')}`);
        if (document.cut) tell(`${document.name} ${say('is very long. Only the first part is used.')}`);
        if (staysHere) tell(`${document.name} ${say('will not be sent to a cloud model: Reference files is off in Settings › AI Providers › Privacy.')}`);
      }).catch(() => {
        if (stillWanted()) tell(`${file.name} ${say(documentErrorText(undefined))}`);
        drop();
      });
      reads.current.add(reading);
      void reading.finally(() => reads.current.delete(reading));
    }
  }, [forget, put]);

  const remove = useCallback((id: string) => {
    const doc = tray.current.find((d) => d.id === id);
    put(tray.current.filter((d) => d.id !== id));
    if (doc && !doc.reading) forget([id]);
  }, [forget, put]);

  const clear = useCallback(() => {
    forget([...away.current, ...tray.current.filter((d) => !d.reading).map((d) => d.id)]);
    away.current.clear();
    put([]);
    setNotice(null);
  }, [forget, put]);

  /** Takes the documents off the tray for the answer being asked for. */
  const take = useCallback(async (): Promise<AttachedDocument[]> => {
    if (!tray.current.length) return [];
    if (reads.current.size) {
      await Promise.race([Promise.all(reads.current), new Promise((done) => setTimeout(done, READ_WAIT_MS))]);
    }
    const ready = tray.current.filter((d) => !d.reading);
    const late = tray.current.filter((d) => d.reading);
    put(late);
    for (const doc of ready) away.current.add(doc.id);
    if (late.length) setNotice(tRef.current('A document is still being read. It goes with your next question.'));
    return ready;
  }, [put]);

  /** Back on the tray, for the next question. */
  const giveBack = useCallback((docs: AttachedDocument[]) => {
    const own = docs.filter((d) => away.current.delete(d.id));
    if (!own.length) return;
    const back = returnToTray(tray.current, own);
    put(back.tray);
    if (!back.dropped.length) return;
    forget(back.dropped.map((d) => d.id));
    setNotice(`${back.dropped.map((d) => d.name).join(', ')} ${tRef.current('was removed: 3 documents at most.')}`);
  }, [forget, put]);

  /** The answer is over. Whatever it did not use up comes back. */
  const settle = useCallback(async (taken: AttachedDocument[]) => {
    const own = taken.filter((d) => away.current.has(d.id));
    if (!own.length) return;
    // Main not answering is no reason to lose them.
    const result = await window.electronAPI?.settleDocuments?.(own.map((d) => d.id)).catch(() => null);
    const isKept = (d: AttachedDocument) => !result?.success || result.kept.includes(d.id);
    for (const doc of own) if (!isKept(doc)) away.current.delete(doc.id);
    giveBack(own.filter(isKept).map((d) => (result?.success ? { id: d.id, name: d.name, ...(result.withheld ? { withheld: true as const } : {}) } : d)));
    if (result?.withheld) {
      setNotice(tRef.current('Your document was not used: Reference files is off for cloud models in Settings › AI Providers › Privacy. Turn it on, or pick a model on this computer.'));
    }
  }, [giveBack]);

  return useMemo(
    () => ({ documents, notice, tray, attach, remove, clear, take, giveBack, settle }),
    [documents, notice, attach, remove, clear, take, giveBack, settle],
  );
}
