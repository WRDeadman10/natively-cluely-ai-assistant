/**
 * Documents attached on the overlay: which dropped files they are, what the
 * tray holds after an answer, and the words for each thing that can go wrong.
 * Main reads the files and keeps their text (electron/utils/overlayDocumentAttach.ts);
 * the overlay has only ids and names.
 */
import { imageFilesFromDrop } from './overlayImageDrop.mjs';

/** At once, on one question. Main holds a request to the same number. */
export const MAX_ATTACHED_DOCUMENTS = 3;

/**
 * Every dropped file that is not a picture the overlay takes, by name. Main
 * says which of them it cannot read, so none is dropped without a word.
 *
 * @template {{ name?: unknown }} F
 * @param {ArrayLike<F> | null | undefined} files
 * @returns {F[]}
 */
export function documentFilesFromDrop(files) {
  if (!files || files.length === 0) return [];
  const images = new Set(imageFilesFromDrop(files));
  return Array.from(files).filter((file) => !images.has(file));
}

/**
 * The tray when documents come back from an answer that did not use them up.
 * They go in front, in the order they had. Over the limit, the oldest give way
 * to what the user attached since.
 *
 * @template {{ id: string }} D
 * @param {D[]} tray
 * @param {D[]} back
 * @returns {{ tray: D[], dropped: D[] }}
 */
export function returnToTray(tray, back) {
  const here = new Set(tray.map((d) => d.id));
  const all = [...back.filter((d) => !here.has(d.id)), ...tray];
  const over = Math.max(0, all.length - MAX_ATTACHED_DOCUMENTS);
  return { tray: all.slice(over), dropped: all.slice(0, over) };
}

/** What each refusal says after the file's name. The keys are main's error codes. */
export const DOCUMENT_ERROR_TEXT = {
  invalid_path: 'could not be opened. Drop the file itself, from a folder on this computer.',
  not_a_file: 'is a folder or a link. Drop the file itself.',
  unsupported_type: 'is not a type Natively can read. Use a PDF, Word (.docx), text, table or code file.',
  too_large: 'is over 20 MB. Use a smaller file.',
  empty: 'is empty.',
  no_text: 'has no text in it. It looks scanned: take a screenshot of the page instead.',
  protected: 'is locked with a password. Save a copy without it.',
  unreadable: 'could not be read. It may be damaged, or open in another app.',
};

/** @param {string | undefined} code */
export function documentErrorText(code) {
  return DOCUMENT_ERROR_TEXT[code ?? ''] ?? DOCUMENT_ERROR_TEXT.unreadable;
}
