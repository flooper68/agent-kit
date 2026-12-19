import { timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import net, { isIP, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import tls from 'node:tls';
import { parseArgs } from 'node:util';
import {
  DEFAULT_PROXY_ADMIN_PORT,
  DEFAULT_PROXY_PORT,
  PROXY_ADMIN_TOKEN_HEADER,
  type EgressAuditEntry,
  type EgressRule,
  type ProxyPoolConfig,
} from '@agent-kit/protocol';
import { newId } from '../common.ts';
import { generateLeafCert, type CertPair } from './x509.ts';

// Hardened DAM-style egress proxy (`agent-kit egress-proxy`).
// Runs outside the worker container (dual-homed container on Docker, in-cluster
// Deployment on Kubernetes). Injects real secrets strictly on matching HTTPS
// (host, method, pathPrefix) rules without ever exposing them to the guest.

const MAX_AUDIT_ENTRIES = 2_000;
const MAX_ADMIN_BODY = 2_000_000;
const MAX_LEAF_CACHE = 256;
const LEAF_REFRESH_MARGIN_MS = 24 * 60 * 60_000;
const SAFE_WORKER_HOST = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

const isPrivateIpv4Octets = (
  a: number,
  b: number,
  c: number,
  _d: number
): boolean => {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (RFC 6598)
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast / reserved
  return false;
};

/** Parses any valid IPv6 string (including `::` and embedded IPv4) into 8×16-bit groups. */
const parseIpv6Groups = (raw: string): number[] | null => {
  // Strip optional zone id (e.g. %eth0)
  const ip = raw.split('%')[0]!.toLowerCase();
  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const parseSide = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.includes('.')) {
        // Embedded IPv4 allowed only as final token.
        if (i !== tokens.length - 1 || isIP(tok) !== 4) return null;
        const octets = tok.split('.').map(Number);
        out.push((octets[0]! << 8) | octets[1]!);
        out.push((octets[2]! << 8) | octets[3]!);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseSide(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parseSide(halves[0]!);
  const right = parseSide(halves[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
};

/**
 * Blocks loopback, RFC1918, link-local (169.254.169.254), multicast, ULA,
 * non-canonical IPv6, hex IPv4-mapped (`::ffff:7f00:1`), NAT64, and 6to4 IPs.
 */
export function isPrivateIp(address: string): boolean {
  const ip = address
    .trim()
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  const family = isIP(ip.split('%')[0]!);
  if (family === 4) {
    const [a, b, c, d] = ip.split('.').map(Number) as [
      number,
      number,
      number,
      number,
    ];
    return isPrivateIpv4Octets(a, b, c, d);
  }
  if (family === 6) {
    const g = parseIpv6Groups(ip);
    if (!g) return true;
    const isAllZero = (end: number) => {
      for (let i = 0; i < end; i++) if (g[i] !== 0) return false;
      return true;
    };
    // ::/128 (unspecified) and ::1/128 (loopback) and ::/96 (IPv4-compatible)
    if (isAllZero(6)) return true;
    // ::ffff:0:0/96 (IPv4-mapped, both dotted and hex forms) -> check embedded IPv4
    if (isAllZero(5) && g[5] === 0xffff) {
      return isPrivateIpv4Octets(
        (g[6]! >> 8) & 0xff,
        g[6]! & 0xff,
        (g[7]! >> 8) & 0xff,
        g[7]! & 0xff
      );
    }
    // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      if (g[2] === 0x0001) return true;
      if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) return true;
    }
    // 100::/64 (discard-only)
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    // 2001:db8::/32 (documentation)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    // 2002::/16 (6to4 tunneling)
    if (g[0] === 0x2002) return true;
    // fc00::/7 (ULA)
    if ((g[0]! & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local) and fec0::/10 (deprecated site-local)
    if ((g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (multicast)
    if ((g[0]! & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export function hostMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase();
  const p = pattern.toLowerCase();
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // ".example.com"
    return h.length > suffix.length && h.endsWith(suffix);
  }
  return h === p;
}

/** Rejects path traversal tokens (`..`, encoded `%2e`, `%2f`, `%5c`, NUL, `\`). */
export function safeNormalizedPath(rawUrl: string): string | null {
  if (!rawUrl || rawUrl.includes('\0') || rawUrl.includes('\\')) return null;
  const qIdx = rawUrl.indexOf('?');
  const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  if (!rawPath.startsWith('/')) return null;
  if (/%2e|%2f|%5c|%00/i.test(rawPath)) return null;
  const segments = rawPath.split('/');
  if (segments.some((s) => s === '..' || s === '.')) return null;
  return rawPath;
}

const pathPrefixMatches = (pathname: string, prefix: string): boolean => {
  if (prefix === '/') return pathname.startsWith('/');
  if (prefix.endsWith('/')) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
};

export function matchRule(
  rules: EgressRule[],
  host: string,
  method?: string,
  pathname?: string
): EgressRule | null {
  for (const rule of rules) {
    if (!rule.hosts.some((p) => hostMatches(host, p))) continue;
    if (
      method &&
      rule.methods?.length &&
      !rule.methods.some((m) => m.toUpperCase() === method.toUpperCase())
    )
      continue;
    if (
      pathname !== undefined &&
      rule.pathPrefixes?.length &&
      !rule.pathPrefixes.some((prefix) => pathPrefixMatches(pathname, prefix))
    )
      continue;
    return rule;
  }
  return null;
}

const stripHostPort = (hostHeader: string): string => {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end === -1 ? trimmed : trimmed.slice(1, end);
  }
  const colon = trimmed.indexOf(':');
  return colon === -1 ? trimmed : trimmed.slice(0, colon);
};

/** Applies DAM credential substitution to outgoing headers (never mutating input). */
export function applyCredentialInjection(
  headers: Record<string, string | string[] | undefined>,
  rule: EgressRule,
  secrets: Record<string, string>
): {
  headers: Record<string, string | string[] | undefined>;
  injected: boolean;
} {
  const out = { ...headers };
  const inj = rule.inject;
  if (!inj) return { headers: out, injected: false };
  const secret = secrets[inj.secretKey];
  if (!secret) return { headers: out, injected: false };

  const headerKey = (inj.headerName || 'authorization').toLowerCase();
  const currentRaw = out[headerKey];
  const current = Array.isArray(currentRaw)
    ? currentRaw.join(', ')
    : (currentRaw ?? '');

  switch (inj.target) {
    case 'header': {
      if (!inj.placeholder || current === inj.placeholder) {
        out[headerKey] = secret;
        return { headers: out, injected: true };
      }
      return { headers: out, injected: false };
    }
    case 'bearer': {
      const m = /^(Bearer|token)\s+(.+)$/i.exec(current.trim());
      if (!inj.placeholder || (m && m[2] === inj.placeholder)) {
        const scheme =
          m && m[1]!.toLowerCase() === 'token' ? 'token' : 'Bearer';
        out[headerKey] = `${scheme} ${secret}`;
        return { headers: out, injected: true };
      }
      return { headers: out, injected: false };
    }
    case 'replace-in-header': {
      if (inj.placeholder && current.includes(inj.placeholder)) {
        out[headerKey] = current.split(inj.placeholder).join(secret);
        return { headers: out, injected: true };
      }
      return { headers: out, injected: false };
    }
    case 'basic': {
      // Git HTTP Basic auth sends `Authorization: Basic base64("user:placeholder")`.
      const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(current.trim());
      if (!m) return { headers: out, injected: false };
      const decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
      if (!inj.placeholder || !decoded.includes(inj.placeholder))
        return { headers: out, injected: false };
      const swapped = decoded.split(inj.placeholder).join(secret);
      out[headerKey] =
        `Basic ${Buffer.from(swapped, 'utf8').toString('base64')}`;
      return { headers: out, injected: true };
    }
  }
}

const readJsonBody = async <T>(
  req: IncomingMessage,
  maxBytes = MAX_ADMIN_BODY
): Promise<T> => {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) throw new Error('Body too large');
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T;
};

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
};

export interface EgressProxyOptions {
  proxyHost: string;
  proxyPort: number;
  adminHost: string;
  adminPort: number;
  adminToken: string;
  initialConfig?: ProxyPoolConfig | null;
  /** Test-only hook to redirect validated upstream dials to a local mock server. */
  testUpstream?: {
    host: string;
    port: number;
    rejectUnauthorized?: boolean;
  };
  /** Test-only override to permit loopback/private upstream resolution. */
  allowPrivateUpstreamForTest?: boolean;
  log?: (line: string) => void;
}

export interface EgressProxyHandle {
  start(): Promise<void>;
  close(): Promise<void>;
  proxyAddress(): { host: string; port: number };
  adminAddress(): { host: string; port: number };
  setConfig(config: ProxyPoolConfig): void;
  auditEntries(since?: number, limit?: number): EgressAuditEntry[];
}

export function createEgressProxy(
  options: EgressProxyOptions
): EgressProxyHandle {
  const startedAt = Date.now();
  let config: ProxyPoolConfig | null = options.initialConfig ?? null;
  let caFingerprint = config?.caCertPem ?? '';
  const leafCache = new Map<string, CertPair>();
  const activeSockets = new Set<Socket>();
  const audit: EgressAuditEntry[] = [];
  const log = options.log ?? (() => {});

  const trackSocket = (sock: Socket) => {
    activeSockets.add(sock);
    sock.once('close', () => activeSockets.delete(sock));
  };

  const recordAudit = (
    entry: Omit<EgressAuditEntry, 'id' | 'at' | 'machineId'>
  ) => {
    const item: EgressAuditEntry = {
      id: newId('aud'),
      at: Date.now(),
      machineId: config?.poolId ?? 'unconfigured',
      ...entry,
    };
    audit.push(item);
    if (audit.length > MAX_AUDIT_ENTRIES) audit.shift();
  };

  const setConfig = (next: ProxyPoolConfig) => {
    if (next.caCertPem !== caFingerprint) {
      leafCache.clear();
      caFingerprint = next.caCertPem;
    }
    config = next;
  };

  const checkProxyAuth = (req: IncomingMessage): boolean => {
    if (!config) return false;
    const raw = req.headers['proxy-authorization'];
    if (typeof raw !== 'string') return false;
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(raw.trim());
    if (!m) return false;
    const decoded = Buffer.from(m[1]!, 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon === -1) return false;
    const user = decoded.slice(0, colon);
    const pass = decoded.slice(colon + 1);
    return (
      safeEqual(user, config.proxyUser) && safeEqual(pass, config.proxyPassword)
    );
  };

  const resolveSafeIp = async (
    host: string
  ): Promise<{ address: string; family: number } | null> => {
    if (options.testUpstream) {
      return { address: options.testUpstream.host, family: 4 };
    }
    if (isIP(host)) {
      if (!options.allowPrivateUpstreamForTest && isPrivateIp(host))
        return null;
      return { address: host, family: isIP(host) };
    }
    const resolved = await dnsLookup(host, { all: true }).catch(() => []);
    if (!resolved.length) return null;
    for (const r of resolved) {
      if (!options.allowPrivateUpstreamForTest && isPrivateIp(r.address))
        return null;
    }
    return { address: resolved[0]!.address, family: resolved[0]!.family };
  };

  const getLeafCert = (host: string): CertPair => {
    const key = host.toLowerCase();
    const cached = leafCache.get(key);
    if (cached && cached.expiresAt - LEAF_REFRESH_MARGIN_MS > Date.now()) {
      // Refresh LRU insertion order.
      leafCache.delete(key);
      leafCache.set(key, cached);
      return cached;
    }
    if (!config) throw new Error('Proxy not configured');
    const pair = generateLeafCert(key, config.caCertPem, config.caKeyPem);
    leafCache.delete(key);
    leafCache.set(key, pair);
    while (leafCache.size > MAX_LEAF_CACHE) {
      const oldest = leafCache.keys().next().value;
      if (oldest === undefined) break;
      leafCache.delete(oldest);
    }
    return pair;
  };

  // --- Worker Proxy Server (bound strictly to --internal / proxyHost) ---
  const proxyServer = http.createServer((req, res) => {
    void (async () => {
      // Plaintext HTTP proxy path: NEVER injects credentials!
      if (!config) {
        return sendJson(res, 412, {
          error: 'Proxy not configured',
          needsConfig: true,
        });
      }
      if (!checkProxyAuth(req)) {
        res.writeHead(407, { 'proxy-authenticate': 'Basic realm="agent-kit"' });
        res.end('Proxy authentication required');
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(req.url ?? '');
      } catch {
        res.writeHead(400);
        res.end('Invalid proxy URL');
        return;
      }
      if (parsed.protocol !== 'http:') {
        res.writeHead(403);
        res.end('Unsupported scheme');
        return;
      }
      const host = parsed.hostname.toLowerCase();
      const port = parsed.port ? Number(parsed.port) : 80;
      const method = req.method || 'GET';
      const pathname = safeNormalizedPath(parsed.pathname);
      if (!pathname) {
        recordAudit({
          host,
          method,
          path: parsed.pathname,
          action: 'blocked',
          status: 403,
          reason: 'Disallowed path',
        });
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      const rule = matchRule(config.rules, host, method, pathname);
      if (config.egressMode === 'allowlist' && !rule) {
        recordAudit({
          host,
          method,
          path: pathname,
          action: 'blocked',
          status: 403,
          reason: 'Host not in egress allowlist',
        });
        res.writeHead(403);
        res.end('Blocked by egress policy');
        return;
      }
      const target = await resolveSafeIp(host);
      if (!target) {
        recordAudit({
          host,
          method,
          path: pathname,
          action: 'blocked',
          status: 403,
          reason: 'Private or unresolvable destination',
        });
        res.writeHead(403);
        res.end('Blocked destination');
        return;
      }
      const headers = { ...req.headers };
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      headers.host = parsed.host;
      const upstream = http.request(
        {
          host: target.address,
          port: options.testUpstream ? options.testUpstream.port : port,
          method,
          path: `${parsed.pathname}${parsed.search}`,
          headers,
        },
        (upRes) => {
          recordAudit({
            host,
            method,
            path: pathname,
            ruleId: rule?.id,
            ruleName: rule?.name,
            action: 'allowed',
            status: upRes.statusCode,
          });
          upRes.on('error', () => {
            res.destroy();
          });
          res.writeHead(upRes.statusCode ?? 502, upRes.headers);
          upRes.pipe(res);
        }
      );
      upstream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(502);
          res.end('Upstream error');
        } else {
          res.destroy();
        }
      });
      res.on('close', () => {
        if (!res.writableEnded) upstream.destroy();
      });
      req.pipe(upstream);
    })().catch((err) => {
      log(`egress-proxy: http error: ${(err as Error).message}`);
      if (!res.headersSent) {
        res.writeHead(500);
        res.end('Proxy error');
      } else {
        res.destroy();
      }
    });
  });

  proxyServer.on(
    'connect',
    (req: IncomingMessage, clientSocket: Socket, head: Buffer) => {
      trackSocket(clientSocket);
      clientSocket.on('error', () => clientSocket.destroy());

      void (async () => {
        const failSocket = (status: number, text: string, body?: string) => {
          if (clientSocket.destroyed) return;
          const payload = body
            ? `HTTP/1.1 ${status} ${text}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
            : `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`;
          clientSocket.end(payload);
        };

        if (!config) {
          return failSocket(
            412,
            'Precondition Failed',
            JSON.stringify({ error: 'Proxy not configured', needsConfig: true })
          );
        }
        if (!checkProxyAuth(req)) {
          if (!clientSocket.destroyed) {
            clientSocket.end(
              'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="agent-kit"\r\nConnection: close\r\n\r\n'
            );
          }
          return;
        }

        const authority = req.url ?? '';
        const lastColon = authority.lastIndexOf(':');
        const rawHost =
          lastColon === -1 ? authority : authority.slice(0, lastColon);
        const port =
          lastColon === -1 ? 443 : Number(authority.slice(lastColon + 1));
        const connectHost = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
        if (
          !connectHost ||
          !Number.isInteger(port) ||
          port < 1 ||
          port > 65535
        ) {
          return failSocket(400, 'Bad Request');
        }

        // Disallow raw IP literals in allowlist mode.
        if (config.egressMode === 'allowlist' && isIP(connectHost)) {
          recordAudit({
            host: connectHost,
            method: 'CONNECT',
            path: '/',
            action: 'blocked',
            status: 403,
            reason: 'IP literals disallowed in allowlist mode',
          });
          return failSocket(403, 'Forbidden');
        }

        const hostRules = config.rules.filter((r) =>
          r.hosts.some((p) => hostMatches(connectHost, p))
        );
        if (config.egressMode === 'allowlist' && hostRules.length === 0) {
          recordAudit({
            host: connectHost,
            method: 'CONNECT',
            path: '/',
            action: 'blocked',
            status: 403,
            reason: 'Host not in egress allowlist',
          });
          return failSocket(403, 'Forbidden');
        }

        const needsMitm = hostRules.some(
          (r) =>
            Boolean(r.inject) ||
            Boolean(r.methods?.length) ||
            Boolean(r.pathPrefixes?.length)
        );

        // In allowlist or MITM mode, restrict CONNECT to HTTPS port 443 to prevent
        // tunneling arbitrary protocols or injecting secrets to non-HTTPS ports.
        if (
          (config.egressMode === 'allowlist' || needsMitm) &&
          port !== 443 &&
          !options.allowPrivateUpstreamForTest
        ) {
          recordAudit({
            host: connectHost,
            method: 'CONNECT',
            path: '/',
            action: 'blocked',
            status: 403,
            reason: `Port ${port} disallowed for CONNECT`,
          });
          return failSocket(403, 'Forbidden');
        }

        const target = await resolveSafeIp(connectHost);
        if (clientSocket.destroyed) return;
        if (!target) {
          recordAudit({
            host: connectHost,
            method: 'CONNECT',
            path: '/',
            action: 'blocked',
            status: 403,
            reason: 'Private or unresolvable destination',
          });
          return failSocket(403, 'Forbidden');
        }

        if (!needsMitm) {
          // Pure TCP tunnel (open mode or host-only allow rule without injection/path scoping).
          const upstreamPort = options.testUpstream
            ? options.testUpstream.port
            : port;
          const upstream = net.connect(upstreamPort, target.address, () => {
            if (clientSocket.destroyed) {
              upstream.destroy();
              return;
            }
            clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) upstream.write(head);
            upstream.pipe(clientSocket);
            clientSocket.pipe(upstream);
            recordAudit({
              host: connectHost,
              method: 'CONNECT',
              path: '/',
              ruleId: hostRules[0]?.id,
              ruleName: hostRules[0]?.name,
              action: 'allowed',
              status: 200,
            });
          });
          trackSocket(upstream);
          upstream.on('error', () => clientSocket.destroy());
          upstream.on('close', () => clientSocket.destroy());
          clientSocket.on('close', () => upstream.destroy());
          return;
        }

        // TLS MITM termination for credential injection and method/path enforcement.
        let leaf: CertPair;
        try {
          leaf = getLeafCert(connectHost);
        } catch (err) {
          log(
            `egress-proxy: leaf cert error for ${connectHost}: ${(err as Error).message}`
          );
          return failSocket(502, 'Bad Gateway');
        }

        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) clientSocket.unshift(head);
        const tlsSocket = new tls.TLSSocket(clientSocket, {
          isServer: true,
          key: leaf.keyPem,
          cert: leaf.certPem,
        });
        trackSocket(tlsSocket);

        const innerServer = http.createServer((innerReq, innerRes) => {
          void (async () => {
            const cfg = config;
            if (!cfg) {
              return sendJson(innerRes, 412, {
                error: 'Proxy not configured',
                needsConfig: true,
              });
            }
            const method = (innerReq.method || 'GET').toUpperCase();
            const rawUrl = innerReq.url || '/';
            const hostHeader =
              typeof innerReq.headers.host === 'string'
                ? stripHostPort(innerReq.headers.host)
                : '';
            if (!hostHeader || hostHeader !== connectHost) {
              recordAudit({
                host: connectHost,
                method,
                path: rawUrl,
                action: 'blocked',
                status: 403,
                reason: 'Host header mismatch',
              });
              innerRes.writeHead(403);
              innerRes.end('Host header mismatch');
              return;
            }

            const pathname = safeNormalizedPath(rawUrl);
            if (!pathname) {
              recordAudit({
                host: connectHost,
                method,
                path: rawUrl,
                action: 'blocked',
                status: 403,
                reason: 'Disallowed path traversal',
              });
              innerRes.writeHead(403);
              innerRes.end('Disallowed path');
              return;
            }

            const matched = matchRule(cfg.rules, connectHost, method, pathname);
            if (cfg.egressMode === 'allowlist' && !matched) {
              recordAudit({
                host: connectHost,
                method,
                path: pathname,
                action: 'blocked',
                status: 403,
                reason: 'Method or path not allowed by egress rules',
              });
              innerRes.writeHead(403);
              innerRes.end('Blocked by egress policy');
              return;
            }

            const safeTarget = await resolveSafeIp(connectHost);
            if (!safeTarget) {
              recordAudit({
                host: connectHost,
                method,
                path: pathname,
                action: 'blocked',
                status: 403,
                reason: 'Private or unresolvable destination',
              });
              innerRes.writeHead(403);
              innerRes.end('Blocked destination');
              return;
            }

            const cleanedHeaders: Record<
              string,
              string | string[] | undefined
            > = {
              ...innerReq.headers,
            };
            delete cleanedHeaders['proxy-authorization'];
            delete cleanedHeaders['proxy-connection'];
            cleanedHeaders.host =
              port === 443 ? connectHost : `${connectHost}:${port}`;

            const { headers: outHeaders, injected } = matched
              ? applyCredentialInjection(cleanedHeaders, matched, cfg.secrets)
              : { headers: cleanedHeaders, injected: false };

            const upstreamPort = options.testUpstream
              ? options.testUpstream.port
              : port;
            const upstreamReq = https.request(
              {
                host: safeTarget.address,
                port: upstreamPort,
                servername: connectHost,
                rejectUnauthorized:
                  options.testUpstream?.rejectUnauthorized ?? true,
                method,
                path: rawUrl,
                headers: outHeaders,
              },
              (upRes) => {
                // Node's https.request never auto-follows redirects (`redirect: 'manual'`).
                recordAudit({
                  host: connectHost,
                  method,
                  path: pathname,
                  ruleId: matched?.id,
                  ruleName: matched?.name,
                  action: injected ? 'injected' : 'allowed',
                  status: upRes.statusCode,
                });
                upRes.on('error', () => {
                  innerRes.destroy();
                });
                innerRes.writeHead(upRes.statusCode ?? 502, upRes.headers);
                upRes.pipe(innerRes);
              }
            );

            upstreamReq.on('error', () => {
              if (!innerRes.headersSent) {
                innerRes.writeHead(502);
                innerRes.end('Upstream request failed');
              } else {
                innerRes.destroy();
              }
            });
            innerRes.on('close', () => {
              if (!innerRes.writableEnded) upstreamReq.destroy();
            });
            innerReq.pipe(upstreamReq);
          })().catch((err) => {
            log(`egress-proxy: mitm error: ${(err as Error).message}`);
            if (!innerRes.headersSent) {
              innerRes.writeHead(500);
              innerRes.end('Proxy error');
            } else {
              innerRes.destroy();
            }
          });
        });

        tlsSocket.on('error', () => {
          tlsSocket.destroy();
        });
        innerServer.emit('connection', tlsSocket);
      })().catch((err) => {
        log(`egress-proxy: connect error: ${(err as Error).message}`);
        clientSocket.destroy();
      });
    }
  );

  // --- Controller Admin & Worker-Tunnel Server (bound strictly to adminHost / 127.0.0.1) ---
  const checkAdminAuth = (req: IncomingMessage): boolean => {
    const raw = req.headers[PROXY_ADMIN_TOKEN_HEADER];
    return typeof raw === 'string' && safeEqual(raw, options.adminToken);
  };

  const parseTunnelPath = (
    urlStr: string
  ): { host: string; port: number; targetPath: string } | null => {
    const prefix = '/admin/tunnel/';
    if (!urlStr.startsWith(prefix)) return null;
    const rest = urlStr.slice(prefix.length);
    const firstSlash = rest.indexOf('/');
    if (firstSlash === -1) return null;
    const host = rest.slice(0, firstSlash);
    const afterHost = rest.slice(firstSlash + 1);
    const secondSlash = afterHost.indexOf('/');
    const portStr =
      secondSlash === -1 ? afterHost : afterHost.slice(0, secondSlash);
    const targetPath = secondSlash === -1 ? '/' : afterHost.slice(secondSlash);
    const port = Number(portStr);
    if (
      !SAFE_WORKER_HOST.test(host) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    )
      return null;
    return { host, port, targetPath };
  };

  const isValidConfig = (body: unknown): body is ProxyPoolConfig => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
    const c = body as Record<string, unknown>;
    if (
      typeof c.poolId !== 'string' ||
      typeof c.proxyUser !== 'string' ||
      typeof c.proxyPassword !== 'string' ||
      (c.egressMode !== 'open' && c.egressMode !== 'allowlist') ||
      !Array.isArray(c.rules) ||
      typeof c.caCertPem !== 'string' ||
      typeof c.caKeyPem !== 'string' ||
      !c.secrets ||
      typeof c.secrets !== 'object' ||
      Array.isArray(c.secrets)
    ) {
      return false;
    }
    for (const v of Object.values(c.secrets as Record<string, unknown>)) {
      if (typeof v !== 'string') return false;
    }
    for (const r of c.rules) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
      const rule = r as Record<string, unknown>;
      if (
        typeof rule.id !== 'string' ||
        typeof rule.name !== 'string' ||
        !Array.isArray(rule.hosts) ||
        !rule.hosts.every((h) => typeof h === 'string')
      ) {
        return false;
      }
      if (
        rule.methods !== undefined &&
        (!Array.isArray(rule.methods) ||
          !rule.methods.every((m) => typeof m === 'string'))
      ) {
        return false;
      }
      if (
        rule.pathPrefixes !== undefined &&
        (!Array.isArray(rule.pathPrefixes) ||
          !rule.pathPrefixes.every((p) => typeof p === 'string'))
      ) {
        return false;
      }
      if (rule.inject !== undefined) {
        if (
          !rule.inject ||
          typeof rule.inject !== 'object' ||
          Array.isArray(rule.inject)
        )
          return false;
        const inj = rule.inject as Record<string, unknown>;
        if (
          typeof inj.envVar !== 'string' ||
          typeof inj.placeholder !== 'string' ||
          typeof inj.secretKey !== 'string' ||
          (inj.headerName !== undefined &&
            typeof inj.headerName !== 'string') ||
          (inj.target !== 'header' &&
            inj.target !== 'bearer' &&
            inj.target !== 'basic' &&
            inj.target !== 'replace-in-header')
        ) {
          return false;
        }
      }
    }
    return true;
  };

  const adminServer = http.createServer((req, res) => {
    void (async () => {
      if (!checkAdminAuth(req)) {
        return sendJson(res, 401, { error: 'Unauthorized' });
      }
      const urlStr = req.url ?? '/';
      let parsed: URL;
      try {
        parsed = new URL(urlStr, 'http://localhost');
      } catch {
        return sendJson(res, 400, { error: 'Invalid URL' });
      }

      if (req.method === 'GET' && parsed.pathname === '/admin/health') {
        return sendJson(res, 200, {
          ok: true,
          configured: Boolean(config),
          poolId: config?.poolId ?? null,
          uptimeMs: Date.now() - startedAt,
        });
      }

      if (req.method === 'PUT' && parsed.pathname === '/admin/config') {
        try {
          const body = await readJsonBody<unknown>(req);
          if (!isValidConfig(body)) {
            return sendJson(res, 400, { error: 'Invalid proxy config' });
          }
          setConfig(body);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 400, { error: (err as Error).message });
        }
      }

      if (req.method === 'GET' && parsed.pathname === '/admin/audit') {
        const sinceRaw = Number(parsed.searchParams.get('since') ?? 0);
        const limitRaw = Number(parsed.searchParams.get('limit') ?? 200);
        const since = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
        const limit =
          Number.isFinite(limitRaw) && limitRaw >= 1
            ? Math.min(MAX_AUDIT_ENTRIES, Math.floor(limitRaw))
            : 200;
        const filtered = audit
          .filter((e) => !since || e.at >= since)
          .slice(-limit);
        return sendJson(res, 200, { entries: filtered });
      }

      // Controller -> Worker tunnel across `--internal` Docker network.
      const tunnel = parseTunnelPath(urlStr);
      if (tunnel) {
        const headers = { ...req.headers };
        delete headers[PROXY_ADMIN_TOKEN_HEADER];
        headers.host = `${tunnel.host}:${tunnel.port}`;
        const up = http.request(
          {
            host: tunnel.host,
            port: tunnel.port,
            method: req.method,
            path: tunnel.targetPath,
            headers,
          },
          (upRes) => {
            upRes.on('error', () => {
              res.destroy();
            });
            res.writeHead(upRes.statusCode ?? 502, upRes.headers);
            upRes.pipe(res);
          }
        );
        up.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(502);
            res.end('Worker tunnel error');
          } else {
            res.destroy();
          }
        });
        res.on('close', () => {
          if (!res.writableEnded) up.destroy();
        });
        req.pipe(up);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    })().catch((err) => {
      log(`egress-proxy: admin error: ${(err as Error).message}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      else res.destroy();
    });
  });

  // WebSocket upgrade support through `/admin/tunnel/:host/:port/...`.
  adminServer.on('upgrade', (req, socket, head) => {
    const netSock = socket as Socket;
    trackSocket(netSock);
    netSock.on('error', () => netSock.destroy());
    if (!checkAdminAuth(req)) {
      netSock.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    const tunnel = parseTunnelPath(req.url ?? '');
    if (!tunnel) {
      netSock.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    const upstream = net.connect(tunnel.port, tunnel.host, () => {
      if (netSock.destroyed) {
        upstream.destroy();
        return;
      }
      const lines = [`GET ${tunnel.targetPath} HTTP/1.1`];
      for (const [k, v] of Object.entries(req.headers)) {
        if (k.toLowerCase() === PROXY_ADMIN_TOKEN_HEADER || v === undefined)
          continue;
        if (k.toLowerCase() === 'host') {
          lines.push(`host: ${tunnel.host}:${tunnel.port}`);
        } else {
          lines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
        }
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(netSock);
      netSock.pipe(upstream);
    });
    trackSocket(upstream);
    upstream.on('error', () => netSock.destroy());
    upstream.on('close', () => netSock.destroy());
    netSock.on('close', () => upstream.destroy());
  });

  const listen = (server: http.Server, host: string, port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });

  const addrOf = (server: http.Server, fallbackHost: string) => {
    const a = server.address();
    if (!a || typeof a === 'string') return { host: fallbackHost, port: 0 };
    return { host: a.address, port: a.port };
  };

  return {
    async start() {
      await listen(proxyServer, options.proxyHost, options.proxyPort);
      await listen(adminServer, options.adminHost, options.adminPort);
    },
    async close() {
      for (const sock of activeSockets) sock.destroy();
      activeSockets.clear();
      proxyServer.closeAllConnections?.();
      adminServer.closeAllConnections?.();
      await Promise.all([
        new Promise<void>((r) => proxyServer.close(() => r())),
        new Promise<void>((r) => adminServer.close(() => r())),
      ]);
    },
    proxyAddress: () => addrOf(proxyServer, options.proxyHost),
    adminAddress: () => addrOf(adminServer, options.adminHost),
    setConfig,
    auditEntries: (since = 0, limit = 200) =>
      audit.filter((e) => !since || e.at >= since).slice(-limit),
  };
}

const parsePort = (
  raw: string | undefined,
  fallback: number,
  name: string
): number => {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid ${name}: ${raw}`);
  }
  return n;
};

const resolveBindHost = (raw: string): string => {
  if (raw !== 'first-ipv4') return raw;
  for (const entries of Object.values(networkInterfaces())) {
    for (const iface of entries ?? []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return '127.0.0.1';
};

/** CLI entrypoint for `agent-kit egress-proxy`. */
export async function runEgressProxyCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean', short: 'h' },
      'proxy-host': { type: 'string' },
      'proxy-port': { type: 'string' },
      'admin-host': { type: 'string' },
      'admin-port': { type: 'string' },
      'admin-token': { type: 'string' },
    },
  });

  if (values.help) {
    console.log(
      'Usage: agent-kit egress-proxy [--proxy-host <ip>] [--proxy-port <port>] [--admin-host <ip>] [--admin-port <port>] [--admin-token <token>]'
    );
    return;
  }

  const adminToken =
    values['admin-token'] || process.env.AGENT_KIT_PROXY_ADMIN_TOKEN || '';
  if (!adminToken) {
    throw new Error(
      'AGENT_KIT_PROXY_ADMIN_TOKEN or --admin-token is required.'
    );
  }
  delete process.env.AGENT_KIT_PROXY_ADMIN_TOKEN;

  const proxyHost = resolveBindHost(
    values['proxy-host'] || process.env.AGENT_KIT_PROXY_HOST || '127.0.0.1'
  );
  const proxyPort = parsePort(
    values['proxy-port'] ?? process.env.AGENT_KIT_PROXY_PORT,
    DEFAULT_PROXY_PORT,
    '--proxy-port'
  );
  const adminHost = resolveBindHost(
    values['admin-host'] || process.env.AGENT_KIT_ADMIN_HOST || '127.0.0.1'
  );
  const adminPort = parsePort(
    values['admin-port'] ?? process.env.AGENT_KIT_ADMIN_PORT,
    DEFAULT_PROXY_ADMIN_PORT,
    '--admin-port'
  );

  const proxy = createEgressProxy({
    proxyHost,
    proxyPort,
    adminHost,
    adminPort,
    adminToken,
    log: (line) => console.error(line),
  });
  await proxy.start();
  const pa = proxy.proxyAddress();
  const aa = proxy.adminAddress();
  console.log(
    `agent-kit egress-proxy listening: proxy=${pa.host}:${pa.port}, admin=${aa.host}:${aa.port}`
  );

  const shutdown = () => {
    void proxy.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
