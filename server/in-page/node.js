// The few parts of Node.js that the searches need, written for a web page.

// ---- node:net
const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const isIPv4 = (s) => V4.test(s);
const isIPv6 = (s) => /^[0-9a-f:.]+$/i.test(s) && String(s).includes(':') && URL.canParse(`http://[${s}]/`);
export default { isIPv4, isIPv6, isIP: (s) => (isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0) };

// ---- node:url
export function domainToASCII(host) {
  try {
    const name = new URL(`http://${host}/`).hostname;
    return name === String(host).toLowerCase() || /[^\x20-\x7e]/.test(host) ? name : '';
  } catch {
    return '';
  }
}

// ---- node:events
export class EventEmitter {
  #all = new Map();
  setMaxListeners() {}
  on(name, fn) {
    this.#all.set(name, [...(this.#all.get(name) || []), fn]);
    return this;
  }
  off(name, fn) {
    this.#all.set(name, (this.#all.get(name) || []).filter((f) => f !== fn && f.for !== fn));
    return this;
  }
  once(name, fn) {
    const wrapped = (...args) => {
      this.off(name, wrapped);
      fn(...args);
    };
    wrapped.for = fn;
    return this.on(name, wrapped);
  }
  emit(name, ...args) {
    const list = this.#all.get(name) || [];
    for (const fn of list) fn(...args);
    return list.length > 0;
  }
}

// ---- node:buffer
const fromBase64 = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '')), (c) => c.charCodeAt(0));
const latin1 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
};
export class Buffer extends Uint8Array {
  static from(value, encoding) {
    if (typeof value !== 'string') return new Buffer(value);
    return new Buffer(encoding === 'base64' ? fromBase64(value) : new TextEncoder().encode(value));
  }
  static alloc(size) {
    return new Buffer(size);
  }
  static concat(parts) {
    const all = new Buffer(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return all;
  }
  toString(encoding = 'utf8') {
    if (encoding === 'hex') return Array.from(this, (b) => b.toString(16).padStart(2, '0')).join('');
    if (encoding === 'base64') return btoa(latin1(this));
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(this);
  }
  get #view() {
    return new DataView(this.buffer, this.byteOffset, this.byteLength);
  }
  readUInt16BE(at) { return this.#view.getUint16(at); }
  readUInt16LE(at) { return this.#view.getUint16(at, true); }
  readUInt32BE(at) { return this.#view.getUint32(at); }
  readUInt32LE(at) { return this.#view.getUint32(at, true); }
  readInt32LE(at) { return this.#view.getInt32(at, true); }
  readUIntLE(at, bytes) {
    let n = 0;
    for (let i = bytes - 1; i >= 0; i--) n = n * 256 + this.#view.getUint8(at + i);
    return n;
  }
}

// ---- node:crypto. Browsers have SHA-1 and SHA-256 too, but only as promises, and no MD5.
const rotl = (x, n) => (x << n) | (x >>> (32 - n));
/** The message with its length added, cut into blocks of 16 numbers. */
function* blocks(bytes, littleEndian) {
  const size = Math.ceil((bytes.length + 9) / 64) * 64;
  const tail = new Uint8Array(size - (bytes.length & ~63));
  tail.set(bytes.subarray(bytes.length & ~63));
  tail[bytes.length & 63] = 0x80;
  const end = new DataView(tail.buffer, tail.length - 8);
  const [high, low] = [Math.floor(bytes.length / 0x20000000), (bytes.length << 3) >>> 0];
  end.setUint32(littleEndian ? 4 : 0, high, littleEndian);
  end.setUint32(littleEndian ? 0 : 4, low, littleEndian);
  const words = new Int32Array(16);
  for (const part of [bytes.subarray(0, bytes.length & ~63), tail]) {
    const view = new DataView(part.buffer, part.byteOffset, part.length);
    for (let i = 0; i < part.length; i += 64) {
      for (let j = 0; j < 16; j++) words[j] = view.getInt32(i + j * 4, littleEndian);
      yield words;
    }
  }
}

const primes = [];
for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p)) primes.push(n);
const fraction = (x) => ((x - Math.floor(x)) * 0x100000000) | 0;
const K256 = primes.map((p) => fraction(Math.cbrt(p)));
const START256 = primes.slice(0, 8).map((p) => fraction(Math.sqrt(p)));
const K_MD5 = Array.from({ length: 64 }, (_, i) => fraction(Math.abs(Math.sin(i + 1))));
const TURN_MD5 = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];

const HASHES = {
  sha256(bytes) {
    const h = Int32Array.from(START256);
    const w = new Int32Array(64);
    for (const m of blocks(bytes, false)) {
      w.set(m);
      for (let i = 16; i < 64; i++) {
        const [x, y] = [w[i - 15], w[i - 2]];
        w[i] = w[i - 16] + (rotl(x, 25) ^ rotl(x, 14) ^ (x >>> 3)) + w[i - 7] + (rotl(y, 15) ^ rotl(y, 13) ^ (y >>> 10));
      }
      let [a, b, c, d, e, f, g, k] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (k + (rotl(e, 26) ^ rotl(e, 21) ^ rotl(e, 7)) + ((e & f) ^ (~e & g)) + K256[i] + w[i]) | 0;
        const t2 = ((rotl(a, 30) ^ rotl(a, 19) ^ rotl(a, 10)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        [k, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
      }
      [a, b, c, d, e, f, g, k].forEach((v, i) => (h[i] += v));
    }
    return [h, false];
  },
  sha1(bytes) {
    const h = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0);
    const w = new Int32Array(80);
    for (const m of blocks(bytes, false)) {
      w.set(m);
      for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      let [a, b, c, d, e] = h;
      for (let i = 0; i < 80; i++) {
        const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
        [e, d, c, b, a] = [d, c, rotl(b, 30), a, (rotl(a, 5) + f + e + k + w[i]) | 0];
      }
      [a, b, c, d, e].forEach((v, i) => (h[i] += v));
    }
    return [h, false];
  },
  md5(bytes) {
    const h = Int32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476);
    for (const m of blocks(bytes, true)) {
      let [a, b, c, d] = h;
      for (let i = 0; i < 64; i++) {
        const round = i >> 4;
        const f = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
        const at = [i, 5 * i + 1, 3 * i + 5, 7 * i][round] % 16;
        [a, d, c, b] = [d, c, b, (b + rotl((a + f + K_MD5[i] + m[at]) | 0, TURN_MD5[round][i % 4])) | 0];
      }
      [a, b, c, d].forEach((v, i) => (h[i] += v));
    }
    return [h, true];
  },
};

export function createHash(name) {
  const parts = [];
  return {
    update(data) {
      parts.push(typeof data === 'string' ? new TextEncoder().encode(data) : data);
      return this;
    },
    digest() {
      const [words, littleEndian] = HASHES[name](parts.length === 1 ? parts[0] : Buffer.concat(parts));
      const out = new DataView(new ArrayBuffer(words.length * 4));
      words.forEach((n, i) => out.setInt32(i * 4, n, littleEndian));
      return new Buffer(out.buffer).toString('hex');
    },
  };
}
