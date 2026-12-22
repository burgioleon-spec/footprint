// Image lookups: embedded metadata (EXIF / XMP / IPTC, including GPS), file fingerprints,
// and reverse-image-search links. The image is loaded once by the engine (upload or URL).
import exifr from 'exifr';
import { createHash } from 'node:crypto';
import { unique } from './util.js';

export function sniff(buf) {
  if (!buf || buf.length < 12) return undefined;
  const hex = buf.subarray(0, 12).toString('hex');
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (hex.startsWith('89504e47')) return 'image/png';
  if (hex.startsWith('47494638')) return 'image/gif';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (hex.startsWith('49492a00') || hex.startsWith('4d4d002a')) return 'image/tiff';
  if (hex.startsWith('424d')) return 'image/bmp';
  const ftyp = buf.subarray(4, 12).toString();
  if (/^ftyp(heic|heix|hevc|mif1|msf1)/.test(ftyp)) return 'image/heic';
  if (/^ftypavi[fs]/.test(ftyp)) return 'image/avif';
  return undefined;
}

function dimensions(buf, mime) {
  try {
    if (mime === 'image/png') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === 'image/gif') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (mime === 'image/bmp') return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)) };
    if (mime === 'image/webp') {
      const chunk = buf.subarray(12, 16).toString();
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch {
    /* unknown layout */
  }
  return undefined;
}

const text = (v) => {
  if (v === undefined || v === null) return undefined;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString();
  if (Array.isArray(v)) return unique(v.map(text)).join(', ') || undefined;
  if (typeof v === 'object') return text(v.value ?? v.description ?? Object.values(v)[0]);
  const s = String(v).replace(/\u0000/g, '').trim();
  return s || undefined;
};

/**
 * Read an EXIF or XMP date. EXIF stores what the camera's clock showed, usually with no time zone,
 * so without an offset the clock time is kept as it is and marked as such.
 */
function photoTime(value, offset) {
  const m = String(value ?? '').match(/^(\d{4})[:-](\d\d)[:-](\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?(?:\.\d+)?\s*(Z|[+-]\d\d:?\d\d)?)?/);
  if (!m || m[1] === '0000') return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (!m[4]) return { shown: day, iso: `${day}T00:00:00Z`, zoned: false };
  const zone = m[7] || (/^[+-]\d\d:?\d\d$/.test(String(offset || '').trim()) ? String(offset).trim() : undefined);
  const clock = `${m[4]}:${m[5]}:${m[6] || '00'}`;
  const date = new Date(`${day}T${clock}${zone || 'Z'}`);
  if (Number.isNaN(date.getTime())) return null;
  return { shown: `${day} ${clock}${zone ? ` (UTC${zone === 'Z' ? '' : zone})` : ' (camera clock, time zone not recorded)'}`, iso: date.toISOString(), zoned: Boolean(zone) };
}

export default [
  {
    id: 'image-metadata',
    name: 'Photo metadata (EXIF)',
    category: 'Image',
    kind: 'analysis',
    types: ['image'],
    async run({ image }) {
      if (!image?.buffer) throw new Error(image?.error || 'No image to read');
      let m;
      try {
        m = await exifr.parse(image.buffer, { tiff: true, exif: true, gps: true, xmp: true, iptc: true, icc: false, jfif: false, ihdr: true, translateKeys: true, translateValues: true, reviveValues: false, mergeOutput: true });
      } catch {
        m = null;
      }
      if (!m || !Object.keys(m).length) return { extra: { Metadata: 'None found. Social networks and messaging apps usually strip metadata from photos.' }, tags: ['No metadata'] };
      const taken = photoTime(m.DateTimeOriginal, m.OffsetTimeOriginal || m.OffsetTime) || photoTime(m.CreateDate, m.OffsetTimeDigitized || m.OffsetTime) || photoTime(m.DateCreated);
      const edited = photoTime(m.ModifyDate, m.OffsetTime);
      const hasGps = Number.isFinite(m.latitude) && Number.isFinite(m.longitude);
      const author = text(m.Artist || m.creator || m.Creator || m.Byline || m['By-line'] || m.OwnerName || m.CameraOwnerName);
      const place = text([m.City || m.city, m.State || m['Province-State'], m.Country || m.country || m['Country-PrimaryLocationName']].filter(Boolean));
      return {
        name: author,
        location: place,
        coordinates: hasGps ? { lat: m.latitude, lng: m.longitude } : undefined,
        bio: text(m.ImageDescription || m.description || m.Caption || m['Caption-Abstract'] || m.title || m.Headline),
        extra: {
          Camera: [text(m.Make), text(m.Model)].filter(Boolean).join(' ') || undefined,
          Lens: text(m.LensModel || m.Lens),
          'Camera serial number': text(m.BodySerialNumber || m.SerialNumber || m.InternalSerialNumber),
          'Lens serial number': text(m.LensSerialNumber),
          'Date taken': taken?.shown,
          'File last changed': edited && edited.iso !== taken?.iso ? edited.shown : undefined,
          Software: text(m.Software || m.CreatorTool),
          Author: author,
          Copyright: text(m.Copyright || m.rights || m.CopyrightNotice || m['Copyright Notice']),
          GPS: hasGps ? `${m.latitude.toFixed(6)}, ${m.longitude.toFixed(6)}` : undefined,
          Altitude: m.GPSAltitude !== undefined ? `${Math.round(m.GPSAltitude)} m` : undefined,
          'GPS time': photoTime(`${text(m.GPSDateStamp) || ''} ${Array.isArray(m.GPSTimeStamp) ? m.GPSTimeStamp.map((n) => String(Math.floor(n)).padStart(2, '0')).join(':') : ''}Z`)?.shown,
          Place: place,
          Keywords: text(m.Keywords || m.subject),
          Orientation: text(m.Orientation),
          'Exposure': m.ExposureTime ? `1/${Math.round(1 / m.ExposureTime)}s` : undefined,
          'F-number': m.FNumber ? `f/${m.FNumber}` : undefined,
          ISO: m.ISO,
          'Focal length': m.FocalLength ? `${m.FocalLength} mm` : undefined,
        },
        tags: [hasGps && 'GPS location', text(m.Make), m.Software && 'Edited with software'],
        pivots: [author && author.includes(' ') && { type: 'name', value: author, label: 'Photo author' }],
        events: [taken && { date: taken.iso, title: 'Photo taken', detail: taken.zoned ? undefined : 'Camera clock; the time zone was not recorded' }],
        links: hasGps ? [{ label: 'Open location in OpenStreetMap', url: `https://www.openstreetmap.org/?mlat=${m.latitude}&mlon=${m.longitude}#map=16/${m.latitude}/${m.longitude}` }] : [],
        raw: Object.fromEntries(Object.entries(m).filter(([, v]) => !(v instanceof Uint8Array) && !(typeof v === 'object' && v && v.buffer instanceof ArrayBuffer)).slice(0, 200)),
      };
    },
  },
  {
    id: 'image-file',
    name: 'File fingerprint',
    category: 'Image',
    kind: 'analysis',
    types: ['image'],
    async run({ image }) {
      if (!image?.buffer) throw new Error(image?.error || 'No image to read');
      const buf = image.buffer;
      const mime = sniff(buf) || image.contentType || 'unknown';
      const dim = dimensions(buf, mime);
      return {
        extra: {
          'File name': image.name,
          Source: image.source === 'url' ? image.url : 'Uploaded file',
          Format: mime,
          Size: `${(buf.length / 1024).toFixed(1)} KB`,
          Dimensions: dim ? `${dim.width} × ${dim.height}` : undefined,
          'SHA-256': createHash('sha256').update(buf).digest('hex'),
          MD5: createHash('md5').update(buf).digest('hex'),
        },
        raw: { mime, size: buf.length, dimensions: dim },
      };
    },
  },
  {
    id: 'reverse-image',
    name: 'Reverse image search',
    category: 'Manual checks',
    kind: 'links',
    types: ['image'],
    async run({ image }) {
      const url = image?.source === 'url' ? image.url : undefined;
      const e = url ? encodeURIComponent(url) : '';
      return {
        title: url ? 'Search the web for this image' : 'Upload the image to these engines',
        subtitle: url ? 'Each engine looks for copies and similar images.' : 'Uploaded files stay on your machine, so open an engine and upload the file there.',
        links: url
          ? [
              { label: 'Google Lens', url: `https://lens.google.com/uploadbyurl?url=${e}` },
              { label: 'Bing Visual Search', url: `https://www.bing.com/images/search?view=detailv2&iss=sbi&form=SBIVSP&sbisrc=UrlPaste&q=imgurl:${e}` },
              { label: 'Yandex Images', url: `https://yandex.com/images/search?rpt=imageview&url=${e}` },
              { label: 'TinEye', url: `https://tineye.com/search?url=${e}` },
            ]
          : [
              { label: 'Google Lens', url: 'https://lens.google.com/' },
              { label: 'Bing Visual Search', url: 'https://www.bing.com/visualsearch' },
              { label: 'Yandex Images', url: 'https://yandex.com/images/' },
              { label: 'TinEye', url: 'https://tineye.com/' },
            ],
      };
    },
  },
];
