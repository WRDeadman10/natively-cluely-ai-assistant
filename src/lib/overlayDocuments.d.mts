export declare const MAX_ATTACHED_DOCUMENTS: number;

export declare function documentFilesFromDrop<F extends { name?: unknown }>(files: ArrayLike<F> | null | undefined): F[];

export declare function returnToTray<D extends { id: string }>(tray: D[], back: D[]): { tray: D[]; dropped: D[] };

export declare const DOCUMENT_ERROR_TEXT: Record<string, string>;

export declare function documentErrorText(code: string | undefined): string;
