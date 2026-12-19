import {
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  randomBytes,
  X509Certificate,
  type KeyObject,
} from 'node:crypto';

// Minimal zero-dependency X.509 v3 CA & leaf certificate generator (ECDSA P-256
// + SHA-256) for the DAM MITM egress proxy. Works identically on Linux, macOS,
// and Windows without shelling out to `openssl`.

const derLen = (len: number): Buffer => {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};

const derTag = (tag: number, content: Buffer): Buffer =>
  Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);

const derSeq = (...items: Buffer[]) => derTag(0x30, Buffer.concat(items));
const derSet = (...items: Buffer[]) => derTag(0x31, Buffer.concat(items));
const derExplicit = (n: number, content: Buffer) => derTag(0xa0 | n, content);

const derInt = (val: Buffer | number): Buffer => {
  let buf: Buffer;
  if (typeof val === 'number') {
    if (val === 0) buf = Buffer.from([0]);
    else {
      const bytes: number[] = [];
      let n = val;
      while (n > 0) {
        bytes.unshift(n & 0xff);
        n >>= 8;
      }
      buf = Buffer.from(bytes);
    }
  } else {
    buf = val;
  }
  // Strip leading 0x00 bytes while preserving positive sign bit.
  let start = 0;
  while (start < buf.length - 1 && buf[start] === 0) start++;
  let trimmed = buf.subarray(start);
  if (trimmed[0]! & 0x80) trimmed = Buffer.concat([Buffer.from([0]), trimmed]);
  return derTag(0x02, trimmed);
};

const derBitString = (content: Buffer): Buffer =>
  derTag(0x03, Buffer.concat([Buffer.from([0]), content]));

const derOctetString = (content: Buffer): Buffer => derTag(0x04, content);

const derOid = (oid: string): Buffer => {
  const parts = oid.split('.').map(Number);
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i]!;
    const enc: number[] = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      enc.unshift(0x80 | (v & 0x7f));
      v >>= 7;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
};

const derUtf8 = (text: string): Buffer =>
  derTag(0x0c, Buffer.from(text, 'utf8'));

const derTime = (date: Date): Buffer => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = date.getUTCFullYear();
  const tail =
    `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  // RFC 5280 §4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050 onward.
  if (year >= 1950 && year <= 2049) {
    return derTag(0x17, Buffer.from(`${pad(year % 100)}${tail}`, 'ascii'));
  }
  return derTag(0x18, Buffer.from(`${year}${tail}`, 'ascii'));
};

/** Reads one ASN.1 DER TLV at `offset`, returning its total slice and next offset. */
const readDerTlv = (
  buf: Buffer,
  offset: number
): { tlv: Buffer; contentStart: number; next: number } => {
  if (offset + 2 > buf.length) throw new Error('Truncated DER');
  const firstLen = buf[offset + 1]!;
  let len = firstLen;
  let contentStart = offset + 2;
  if (firstLen & 0x80) {
    const count = firstLen & 0x7f;
    if (count === 0 || offset + 2 + count > buf.length)
      throw new Error('Invalid DER length');
    len = 0;
    for (let i = 0; i < count; i++) {
      len = len * 256 + buf[offset + 2 + i]!;
    }
    contentStart = offset + 2 + count;
  }
  const next = contentStart + len;
  if (next > buf.length) throw new Error('DER length exceeds buffer');
  return { tlv: buf.subarray(offset, next), contentStart, next };
};

/** Extracts the raw DER Subject Name TLV from a DER-encoded X.509 certificate. */
const extractRawSubject = (certDer: Buffer): Buffer | null => {
  try {
    const outer = readDerTlv(certDer, 0);
    const tbs = readDerTlv(certDer, outer.contentStart);
    let pos = tbs.contentStart;
    // Optional [0] version
    if (certDer[pos] === 0xa0) pos = readDerTlv(certDer, pos).next;
    // serialNumber
    pos = readDerTlv(certDer, pos).next;
    // signature algorithm
    pos = readDerTlv(certDer, pos).next;
    // issuer
    pos = readDerTlv(certDer, pos).next;
    // validity
    pos = readDerTlv(certDer, pos).next;
    // subject
    return Buffer.from(readDerTlv(certDer, pos).tlv);
  } catch {
    return null;
  }
};

const derName = (cn: string): Buffer =>
  derSeq(derSet(derSeq(derOid('2.5.4.3'), derUtf8(cn))));

// ecdsa-with-SHA256 (1.2.840.10045.4.3.2)
const ECDSA_SHA256_ALG = derSeq(derOid('1.2.840.10045.4.3.2'));

const derExt = (oid: string, critical: boolean, value: Buffer): Buffer =>
  derSeq(
    derOid(oid),
    ...(critical ? [Buffer.from([0x01, 0x01, 0xff])] : []),
    derOctetString(value)
  );

const toPem = (label: string, der: Buffer): string => {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
};

const signCert = (tbs: Buffer, signerKey: KeyObject): string => {
  const sig = createSign('sha256').update(tbs).sign(signerKey);
  const cert = derSeq(tbs, ECDSA_SHA256_ALG, derBitString(sig));
  return toPem('CERTIFICATE', cert);
};

export interface CertPair {
  certPem: string;
  keyPem: string;
  expiresAt: number;
}

/** Generates a self-signed ECDSA P-256 Root CA valid for 10 years. */
export function generateCa(commonName = 'Agent Kit DAM Proxy CA'): CertPair {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const now = new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + 10 * 365 * 24 * 60 * 60_000);
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f || 1;

  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  // BasicConstraints: CA=TRUE
  const basicConstraints = derExt(
    '2.5.29.19',
    true,
    derSeq(Buffer.from([0x01, 0x01, 0xff]))
  );
  // KeyUsage: keyCertSign (bit 5) | cRLSign (bit 6) -> 0x06, unused bits 1
  const keyUsage = derExt(
    '2.5.29.15',
    true,
    derTag(0x03, Buffer.from([0x01, 0x06]))
  );

  const tbs = derSeq(
    derExplicit(0, derInt(2)), // v3
    derInt(serial),
    ECDSA_SHA256_ALG,
    derName(commonName.slice(0, 64)),
    derSeq(derTime(notBefore), derTime(notAfter)),
    derName(commonName.slice(0, 64)),
    spki,
    derExplicit(3, derSeq(basicConstraints, keyUsage))
  );

  return {
    certPem: signCert(tbs, privateKey),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    expiresAt: notAfter.getTime(),
  };
}

/**
 * Generates an ECDSA P-256 TLS server leaf certificate for `host`, signed by
 * the provided CA cert/key.
 */
export function generateLeafCert(
  host: string,
  caCertPem: string,
  caKeyPem: string
): CertPair {
  const caKey = createPrivateKey(caKeyPem);
  const caX509 = new X509Certificate(caCertPem);
  const issuerCnMatch = /CN=([^\n,]+)/.exec(caX509.subject);
  const fallbackIssuer = derName(
    (issuerCnMatch?.[1]?.trim() || 'Agent Kit DAM Proxy CA').slice(0, 64)
  );
  const issuerDer = extractRawSubject(caX509.raw) ?? fallbackIssuer;

  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const now = new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + 7 * 24 * 60 * 60_000);
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f || 1;

  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const basicConstraints = derExt('2.5.29.19', true, derSeq());
  // KeyUsage: digitalSignature (bit 0) -> 0x80, unused bits 7
  const keyUsage = derExt(
    '2.5.29.15',
    true,
    derTag(0x03, Buffer.from([0x07, 0x80]))
  );
  // ExtKeyUsage: id-kp-serverAuth (1.3.6.1.5.5.7.3.1)
  const extKeyUsage = derExt(
    '2.5.29.37',
    false,
    derSeq(derOid('1.3.6.1.5.5.7.3.1'))
  );
  // SubjectAltName: dNSName [2] IMPLICIT IA5String
  const san = derExt(
    '2.5.29.17',
    false,
    derSeq(derTag(0x82, Buffer.from(host, 'ascii')))
  );

  const tbs = derSeq(
    derExplicit(0, derInt(2)),
    derInt(serial),
    ECDSA_SHA256_ALG,
    issuerDer,
    derSeq(derTime(notBefore), derTime(notAfter)),
    derName(host.slice(0, 64)),
    spki,
    derExplicit(3, derSeq(basicConstraints, keyUsage, extKeyUsage, san))
  );

  return {
    certPem: signCert(tbs, caKey),
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    expiresAt: notAfter.getTime(),
  };
}
