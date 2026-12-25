import React from 'react';
import { FileText, Loader2, X } from 'lucide-react';
import { ChromeFold, type RequestHeightMotion } from './ChromeFold';
import type { AttachedDocument } from './useAttachedDocuments';

/**
 * The documents that go with the next question, above the input like the
 * screenshots. No `title` anywhere: Chromium draws one in a window of its own.
 */
export const DocumentTray: React.FC<{
  documents: AttachedDocument[];
  notice: string | null;
  onRemove: (id: string) => void;
  overlayVisible: boolean;
  requestHeightMotion?: RequestHeightMotion;
  surfaceClassName: string;
  surfaceStyle?: React.CSSProperties;
  t: (key: string) => string;
}> = ({ documents, notice, onRemove, overlayVisible, requestHeightMotion, surfaceClassName, surfaceStyle, t }) => (
  <ChromeFold
    show={documents.length > 0 || notice !== null}
    overlayVisible={overlayVisible}
    requestHeightMotion={requestHeightMotion}
    innerClassName="pb-2"
    testId="document-tray"
  >
    <div className={`rounded-lg p-2 border ${surfaceClassName}`} style={surfaceStyle}>
      {documents.length > 0 && (
        <>
          <ul className="flex flex-wrap gap-1.5" aria-label={t('Attached documents')}>
            {documents.map((doc) => (
              <li
                key={doc.id}
                className="flex items-center gap-1.5 max-w-full rounded-md border pl-2 pr-1 py-1 text-[11px] overlay-control-surface overlay-text-primary"
              >
                {doc.reading
                  ? <Loader2 className="w-3 h-3 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  : <FileText className="w-3 h-3 shrink-0 opacity-70" aria-hidden="true" />}
                <span className="truncate max-w-[200px]">{doc.name}</span>
                {doc.reading && <span className="shrink-0 overlay-text-muted">{t('Reading…')}</span>}
                <button
                  type="button"
                  onClick={() => onRemove(doc.id)}
                  aria-label={`${t('Remove')} ${doc.name}`}
                  className="p-1 rounded-full shrink-0 overlay-icon-surface-hover overlay-text-interactive"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <span className="block mt-1.5 text-[10px] overlay-text-muted">{t('Goes with your next question only')}</span>
        </>
      )}
      {notice && (
        <p role="status" className={`text-[11px] whitespace-pre-line break-words text-amber-600 dark:text-amber-300 ${documents.length ? 'mt-1.5' : ''}`}>
          {notice}
        </p>
      )}
    </div>
  </ChromeFold>
);

export default DocumentTray;
