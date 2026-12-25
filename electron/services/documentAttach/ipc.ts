import type { RegisterFeature } from '../localFeatures';
import { attachOverlayDocument, documentsStayHere, releaseOverlayDocuments, settleOverlayDocuments } from '../../utils/overlayDocumentAttach';

/** Documents dropped on the overlay for the next question (utils/overlayDocumentAttach.ts). Text never goes to the window. */
export const registerDocumentAttachIpc: RegisterFeature = (_appState, safeHandle) => {
    safeHandle('document-attach:add', async (_event, filePath: unknown) => {
        const result = await attachOverlayDocument(filePath);
        // Said now, not after a question that went without it.
        return result.success ? { ...result, staysHere: documentsStayHere() } : result;
    });
    safeHandle('document-attach:settle', async (_event, ids: unknown) => ({ success: true, ...settleOverlayDocuments(ids) }));
    safeHandle('document-attach:release', async (_event, ids: unknown) => {
        releaseOverlayDocuments(ids);
        return { success: true };
    });
};
