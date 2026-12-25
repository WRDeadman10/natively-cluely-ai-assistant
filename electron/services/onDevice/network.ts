/**
 * The last line of "Keep everything on this computer": while the switch is on,
 * the main process cannot open a connection to another computer, whatever code
 * asks for it. The features refuse first, with a message that fits; this makes
 * a forgotten one fail instead of send.
 *
 *  - fetch and http(s).request: judged by address and path, since one server
 *    (the Natively API) takes both plan checks and prompts.
 *  - every socket (WebSocket, gRPC, HTTP/2, TLS): judged by host.
 *  - the windows' own requests: Electron's webRequest, by the same rules.
 *
 * ALLOWED carries no meeting content: updates, model downloads, plan and
 * licence checks, reading the calendar. Anything not listed is refused.
 *
 * Not covered here: child processes and worker threads. The ones that receive
 * content are refused where they are used (Hindsight, reranker extensions).
 */

import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { urlToHttpOptions } from 'node:url';
import { DEFAULT_NATIVELY_API_URL, nativelyApiBase } from '../nativelyApiBase';
import { isLoopbackHost, namesCloudModel, onDeviceOnly, OnDeviceRefusedError } from './policy';

interface AllowedRule {
    host: (host: string) => boolean;
    method: RegExp;
    path: RegExp;
}

const READ = /^(?:GET|HEAD)$/;
const hostOf = (url: string): string => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
const isNatively = (host: string): boolean => host === hostOf(DEFAULT_NATIVELY_API_URL) || host === hostOf(nativelyApiBase());
const one = (...hosts: string[]) => (host: string): boolean => hosts.includes(host);
const under = (...domains: string[]) => (host: string): boolean => domains.some((d) => host === d || host.endsWith(`.${d}`));

export const ALLOWED: readonly AllowedRule[] = [
    // Plan, trial, licence and usage-count checks, and the app's notices. No chat, speech, search or notes path.
    {
        host: isNatively,
        method: /^(?:GET|HEAD|POST)$/,
        path: /^\/(?:v1\/(?:usage(?:\/audit)?|plans|pro\/verify|licence\/identify|evidence\/presence|trial\/(?:start|status|convert)|upgrade-link|yearly-upgrade|pack\/meeting-tick|notices(?:\/[\w/.-]*)?)|keys\/resend)\/?$/,
    },
    // Turning an earlier share link off: takes content back, sends none.
    { host: isNatively, method: /^DELETE$/, path: /^\/v1\/share\/[\w-]+$/ },
    // Updates and release notes.
    { host: under('github.com', 'githubusercontent.com'), method: READ, path: /^\// },
    // Model downloads.
    { host: under('huggingface.co', 'hf.co'), method: READ, path: /^\// },
    // Reading the calendar the user connected, and renewing its sign-in.
    { host: one('www.googleapis.com'), method: READ, path: /^\/calendar\// },
    { host: one('oauth2.googleapis.com'), method: /^POST$/, path: /^\/token$/ },
    { host: one('graph.microsoft.com'), method: READ, path: /^\/v1\.0\/me(?:\/calendarView)?$/ },
    { host: one('login.microsoftonline.com'), method: /^POST$/, path: /^\/[\w.-]+\/oauth2\/v2\.0\/token$/ },
    // "Is the internet there?" (connectivityProbes.ts).
    { host: one('cp.cloudflare.com', 'www.google.com'), method: READ, path: /^\/generate_204$/ },
];

/** May this request leave while the switch is on? Pure. */
export function requestStaysPrivate(url: string, method = 'GET'): boolean {
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    if (['file:', 'data:', 'blob:', 'about:'].includes(u.protocol)) return true;
    const host = u.hostname.toLowerCase();
    if (isLoopbackHost(host)) return true;
    const verb = method.toUpperCase();
    return ALLOWED.some((r) => r.host(host) && r.method.test(verb) && r.path.test(u.pathname));
}

/** Throws while the switch is on and the request is not one of ALLOWED. */
export function assertRequestAllowed(url: string, method?: string): void {
    if (onDeviceOnly() && !requestStaysPrivate(url, method)) throw new OnDeviceRefusedError();
}

/** The socket layer sees no path, so a host is enough here; the request layer above has the path. */
export function socketStaysPrivate(host: string | null | undefined): boolean {
    const h = String(host ?? 'localhost').toLowerCase();
    return isLoopbackHost(h) || ALLOWED.some((r) => r.host(h));
}

/** Nothing answers at a .invalid name (RFC 2606); the socket layer refuses it before any lookup. */
const REFUSED_HOST = 'on-device-only.invalid';

function wrapFetch(original: typeof fetch): typeof fetch {
    return async function onDeviceFetch(this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
        if (onDeviceOnly()) {
            const [input, init] = args;
            const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request)?.url;
            const method = init?.method ?? (typeof input === 'object' && 'method' in input ? (input as Request).method : 'GET');
            assertRequestAllowed(url, method);
            if (typeof init?.body === 'string' && namesCloudModel(init.body)) throw new OnDeviceRefusedError();
        }
        return original.apply(this, args);
    } as typeof fetch;
}

type RequestFn = (...args: any[]) => http.ClientRequest;

function wrapRequest(original: RequestFn, protocol: 'http:' | 'https:'): RequestFn {
    return function onDeviceRequest(this: unknown, ...args: any[]): http.ClientRequest {
        if (!onDeviceOnly()) return original.apply(this, args);
        const hasUrl = typeof args[0] === 'string' || args[0] instanceof URL;
        const given = hasUrl
            ? { ...urlToHttpOptions(new URL(String(args[0]))), ...(args[1] && typeof args[1] === 'object' ? args[1] : {}) }
            : args[0] ?? {};
        if (given.socketPath) return original.apply(this, args);
        const method = String(given.method ?? 'GET').toUpperCase();
        const host = String(given.hostname ?? given.host ?? 'localhost');
        // A proxy tunnel names the real target in its path.
        const target = method === 'CONNECT' ? `https://${given.path}` : `${given.protocol ?? protocol}//${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}${given.path ?? '/'}`;
        if (method === 'CONNECT' ? socketStaysPrivate(hostOf(target)) : requestStaysPrivate(target, method)) return original.apply(this, args);
        // Not a throw: a WebSocket or an SDK expects an 'error' event, and a throw here would escape its handler.
        const callback = args.find((a) => typeof a === 'function');
        return original.call(this, { ...given, host: REFUSED_HOST, hostname: REFUSED_HOST, servername: REFUSED_HOST }, callback);
    };
}

/** The host a Socket.connect() call names, or null for a pipe (never another computer). */
function connectHost(args: any[]): string | null {
    // net.connect passes its normalised [options, callback] array as the one argument.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (first && typeof first === 'object') return first.path ? null : String(first.host ?? 'localhost');
    if (typeof first === 'string' && !/^\d+$/.test(first)) return null;
    return typeof args[1] === 'string' ? args[1] : 'localhost';
}

interface Guard {
    /** Open connections to other computers, so turning the switch on can end them. */
    open: Set<net.Socket>;
}
const GUARD = Symbol.for('natively.onDeviceNetworkGuard');

/** Install once, at the top of main and after anything else that wraps fetch. Does nothing while the switch is off. */
export function installOnDeviceNetworkGuard(): void {
    const g = globalThis as unknown as Record<symbol, Guard | undefined>;
    if (g[GUARD]) return;
    const guard: Guard = g[GUARD] = { open: new Set() };

    if (typeof globalThis.fetch === 'function') globalThis.fetch = wrapFetch(globalThis.fetch);
    for (const [mod, protocol] of [[http, 'http:'], [https, 'https:']] as const) {
        const m = mod as unknown as { request: RequestFn; get: RequestFn };
        m.request = wrapRequest(m.request, protocol);
        m.get = wrapRequest(m.get, protocol);
    }

    const connect = net.Socket.prototype.connect as (...args: any[]) => net.Socket;
    net.Socket.prototype.connect = function onDeviceConnect(this: net.Socket, ...args: any[]): net.Socket {
        const host = connectHost(args);
        if (host === null) return connect.apply(this, args);
        if (isLoopbackHost(host)) {
            // "something.localhost" is only as local as the address it resolves to:
            // a hosts file or a name server can point it at another computer.
            if (onDeviceOnly()) {
                this.on('lookup', (_error, address) => {
                    if (address && !isLoopbackHost(address)) this.destroy(new OnDeviceRefusedError());
                });
            }
            return connect.apply(this, args);
        }
        if (onDeviceOnly() && !socketStaysPrivate(host)) {
            process.nextTick(() => this.destroy(new OnDeviceRefusedError()));
            return this;
        }
        guard.open.add(this);
        this.once('close', () => guard.open.delete(this));
        return connect.apply(this, args);
    } as typeof net.Socket.prototype.connect;
    syncBuiltinESMExports();
}

/** Ends what was already open when the switch went on: a speech socket, a streaming answer. */
export function closeOutsideConnections(): number {
    const guard = (globalThis as unknown as Record<symbol, Guard | undefined>)[GUARD];
    if (!guard) return 0;
    const sockets = [...guard.open];
    for (const socket of sockets) socket.destroy(new OnDeviceRefusedError());
    return sockets.length;
}

interface WebRequestSession {
    webRequest: {
        onBeforeRequest(filter: { urls: string[] }, listener: ((d: { url: string; method: string }, cb: (r: { cancel?: boolean }) => void) => void) | null): void;
    };
}

/** The app's own windows: a picture address written by a model, say, must not carry text out either. */
export function guardWindowRequests(session: WebRequestSession, enabled: boolean): void {
    session.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        enabled ? (details, callback) => callback({ cancel: onDeviceOnly() && !requestStaysPrivate(details.url.replace(/^ws/, 'http'), details.method) }) : null,
    );
}

/** Does this link hand text to a web page or a mail app (a compose window, a prefilled search)? */
export function linkCarriesText(url: string): boolean {
    let u: URL;
    try { u = new URL(url); } catch { return true; }
    if (u.protocol === 'mailto:') return u.search.length > 1;
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const values = [...u.searchParams.entries(), ...new URLSearchParams(u.hash.replace(/^#/, '')).entries()];
    return values.some(([key, value]) => value.length > 0
        && (/^(?:body|subject|su|text|prompt|message|content|q|query)$/i.test(key) || /\s/.test(value.trim()) || value.length > 400));
}
