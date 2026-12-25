/**
 * The address of a speech server the user runs on this computer.
 *
 * Meeting audio goes to it with no key and no encryption, so the only hosts
 * accepted are this computer's own: 127.0.0.0/8, ::1 and the name localhost.
 * Separate from validateSttBaseUrl (curlUtils.ts), which guards the OpenAI key
 * and refuses exactly these hosts.
 *
 * Pure, and imported by Settings (renderer) too: no Node APIs, no platform
 * branches.
 */

export const DEFAULT_LOCAL_SERVER_URL = 'http://127.0.0.1:8000';
/** The name most OpenAI-compatible speech servers accept for whatever they have loaded. */
export const DEFAULT_LOCAL_SERVER_MODEL = 'whisper-1';

const MAX_URL_CHARS = 300;
const MAX_MODEL_CHARS = 200;

export type LocalServerUrlError = 'invalid_address' | 'not_this_computer' | 'address_has_login';

export type LocalServerUrlResult =
    | { ok: true; url: string }
    | { ok: false; error: LocalServerUrlError };

/**
 * A host as WHATWG URL writes it. The parser has already turned every other
 * spelling of an IPv4 address (127.1, 0x7f000001, 2130706433) into four
 * decimal parts, so a look-alike name ("127.0.0.1.example.com") cannot match.
 */
function isLoopbackHost(hostname: string): boolean {
    return hostname === 'localhost' || hostname === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

/**
 * The base address in one form, or why it is refused. Blank means the default.
 * Accepts what people paste: no "http://", a trailing slash, "/v1", or the whole
 * transcription address.
 */
export function parseLocalServerUrl(input: unknown): LocalServerUrlResult {
    if (input !== undefined && input !== null && typeof input !== 'string') return { ok: false, error: 'invalid_address' };
    const raw = (input ?? '').trim();
    if (!raw) return { ok: true, url: DEFAULT_LOCAL_SERVER_URL };
    if (raw.length > MAX_URL_CHARS) return { ok: false, error: 'invalid_address' };
    let url: URL;
    try {
        url = new URL(raw.includes('://') ? raw : `http://${raw}`);
    } catch {
        return { ok: false, error: 'invalid_address' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, error: 'invalid_address' };
    if (url.username || url.password) return { ok: false, error: 'address_has_login' };
    if (!isLoopbackHost(url.hostname)) return { ok: false, error: 'not_this_computer' };
    if (url.search || url.hash) return { ok: false, error: 'invalid_address' };
    const path = url.pathname.replace(/\/+$/, '').replace(/\/audio\/transcriptions$/, '');
    return { ok: true, url: `${url.protocol}//${url.host}${path}` };
}

/** `<base>/v1/<path>`, whether or not the base already ends in a version. */
export function localServerEndpoint(base: string, path: 'audio/transcriptions' | 'models'): string {
    return /\/v\d+$/.test(base) ? `${base}/${path}` : `${base}/v1/${path}`;
}

/** The model name to send, or null when it cannot be one. Blank means the default. */
export function parseLocalServerModel(input: unknown): string | null {
    if (input !== undefined && input !== null && typeof input !== 'string') return null;
    const model = (input ?? '').trim();
    if (!model) return DEFAULT_LOCAL_SERVER_MODEL;
    // eslint-disable-next-line no-control-regex
    return model.length > MAX_MODEL_CHARS || /[\u0000-\u001f\u007f]/.test(model) ? null : model;
}
