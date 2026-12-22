// Phone number lookups.
import { Buffer } from 'node:buffer';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { enc } from './util.js';

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const TYPE_NAMES = {
  MOBILE: 'Mobile',
  FIXED_LINE: 'Landline',
  FIXED_LINE_OR_MOBILE: 'Landline or mobile',
  VOIP: 'VoIP',
  TOLL_FREE: 'Toll free',
  PREMIUM_RATE: 'Premium rate',
  SHARED_COST: 'Shared cost',
  PERSONAL_NUMBER: 'Personal number',
  PAGER: 'Pager',
  UAN: 'Universal access number',
  VOICEMAIL: 'Voicemail',
};

// Open country data (github.com/mledoze/countries, ODbL): one file for every country.
export async function countryInfo(http, code) {
  const all = await http.search('https://raw.githubusercontent.com/mledoze/countries/master/countries.json', { needs: Array, cacheTtl: 24 * 3600e3, maxBytes: 8_000_000, shared: true });
  return all.find((c) => c.cca2 === code) || null;
}

export default [
  {
    id: 'phone-number',
    name: 'Number analysis',
    category: 'Phone',
    kind: 'analysis',
    types: ['phone'],
    test: { positive: '+442079460000' },
    async run({ query }) {
      const p = parsePhoneNumberFromString(query);
      if (!p) return null;
      const type = p.getType();
      const country = p.country ? regionNames.of(p.country) : undefined;
      return {
        phone: p.number,
        location: country,
        extra: {
          Valid: p.isValid(),
          'Line type': TYPE_NAMES[type] || (type ? type : 'Unknown'),
          Country: country,
          'Country code': p.country,
          'Calling code': `+${p.countryCallingCode}`,
          'National number': p.nationalNumber,
          International: p.formatInternational(),
          National: p.formatNational(),
          'E.164': p.number,
          'RFC 3966': p.getURI(),
        },
        tags: [TYPE_NAMES[type], p.isValid() ? 'Valid number' : 'Invalid number', country],
        raw: { number: p.number, country: p.country, type, valid: p.isValid(), possible: p.isPossible() },
      };
    },
  },
  {
    id: 'phone-country',
    name: 'Country details',
    category: 'Phone',
    kind: 'analysis',
    types: ['phone'],
    test: { positive: '+442079460000' },
    async run({ query, http }) {
      const p = parsePhoneNumberFromString(query);
      if (!p?.country) return null;
      const c = await countryInfo(http, p.country);
      if (!c) return null;
      return {
        location: c.name?.common,
        coordinates: Array.isArray(c.latlng) && c.latlng.length === 2 ? { lat: c.latlng[0], lng: c.latlng[1] } : undefined,
        language: Object.values(c.languages || {}).join(', ') || undefined,
        extra: {
          Country: c.name?.official || c.name?.common,
          Capital: (c.capital || []).join(', ') || undefined,
          Region: [c.subregion, c.region].filter(Boolean).join(', '),
          Currency: Object.values(c.currencies || {}).map((x) => `${x.name}${x.symbol ? ` (${x.symbol})` : ''}`).join(', ') || undefined,
          'Map precision': 'Country centre (a phone number does not reveal a precise location)',
        },
        raw: { code: c.cca2, name: c.name?.common, official: c.name?.official, capital: c.capital, region: c.region, subregion: c.subregion, latlng: c.latlng, languages: c.languages, currencies: c.currencies },
      };
    },
  },
  {
    id: 'phone-manual-checks',
    name: 'Messaging apps',
    category: 'Manual checks',
    kind: 'links',
    types: ['phone'],
    async run({ query }) {
      const p = parsePhoneNumberFromString(query);
      if (!p) return null;
      const e164 = p.number;
      const digits = e164.replace(/\D/g, '');
      const q = encodeURIComponent(`"${p.formatInternational()}" OR "${p.formatNational()}" OR "${digits}"`);
      return {
        title: 'Check these yourself',
        subtitle: 'Opening a chat link shows whether the number uses the app. Footprint does not contact these services.',
        links: [
          { label: 'WhatsApp chat link', url: `https://wa.me/${digits}` },
          { label: 'Telegram (works if the number allows lookup)', url: `https://t.me/${e164}` },
          { label: 'Signal chat link', url: `https://signal.me/#p/${e164}` },
          { label: 'Web search for the number', url: `https://duckduckgo.com/?q=${q}` },
          { label: 'Google search for the number', url: `https://www.google.com/search?q=${q}` },
        ],
      };
    },
  },
  {
    id: 'numverify',
    name: 'Numverify',
    category: 'Carrier',
    kind: 'analysis',
    types: ['phone'],
    requires: ['NUMVERIFY_API_KEY'],
    test: { positive: '+14158586273' },
    async run({ query, http, env }) {
      const r = await http.search(`https://apilayer.net/api/validate?access_key=${enc(env.NUMVERIFY_API_KEY)}&number=${enc(query.replace('+', ''))}`);
      if (!r) return null;
      if (r.error) throw new Error(r.error.info || 'Numverify error');
      return {
        phone: r.international_format,
        location: [r.location, r.country_name].filter(Boolean).join(', ') || undefined,
        extra: { Valid: r.valid, Carrier: r.carrier, 'Line type': r.line_type?.replace(/_/g, ' ') },
        tags: [r.carrier, r.line_type?.replace(/_/g, ' ')],
        raw: r,
      };
    },
  },
  {
    id: 'twilio-lookup',
    name: 'Twilio Lookup',
    category: 'Carrier',
    kind: 'analysis',
    types: ['phone'],
    requires: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'],
    test: { positive: '+14159929960' },
    async run({ query, http, env }) {
      const auth = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
      const r = await http.json(`https://lookups.twilio.com/v2/PhoneNumbers/${enc(query)}?Fields=line_type_intelligence,caller_name`, { headers: { authorization: `Basic ${auth}` } });
      if (!r) return null;
      const lt = r.line_type_intelligence || {};
      const kind = lt.type?.replace(/[A-Z]/g, ' $&').toLowerCase().replace('voip', 'VoIP'); // "nonFixedVoip"
      const cn = r.caller_name || {};
      return {
        phone: r.phone_number,
        name: cn.caller_name || undefined,
        extra: { Valid: r.valid, Carrier: lt.carrier_name, 'Line type': kind, 'Mobile country code': lt.mobile_country_code, 'Mobile network code': lt.mobile_network_code, 'Caller type': cn.caller_type },
        tags: [lt.carrier_name, kind],
        raw: r,
      };
    },
  },
];
