// Crypto wallet lookups, all from public block explorers and public lists.
import { walletChain } from '../detect.js';
import { enc, iso, unique } from './util.js';

// Public nodes run by publicnode.com answer balance and transaction-count questions without a key.
const EVM_CHAINS = [
  { id: 'ethereum', label: 'Ethereum', node: 'ethereum', symbol: 'ETH', coin: 'ethereum', explorer: 'https://etherscan.io/address/' },
  { id: 'base', label: 'Base', node: 'base', symbol: 'ETH', coin: 'ethereum', explorer: 'https://basescan.org/address/' },
  { id: 'arbitrum', label: 'Arbitrum One', node: 'arbitrum-one', symbol: 'ETH', coin: 'ethereum', explorer: 'https://arbiscan.io/address/' },
  { id: 'optimism', label: 'OP Mainnet', node: 'optimism', symbol: 'ETH', coin: 'ethereum', explorer: 'https://optimistic.etherscan.io/address/' },
  { id: 'polygon', label: 'Polygon PoS', node: 'polygon-bor', symbol: 'POL', coin: 'polygon-ecosystem-token', explorer: 'https://polygonscan.com/address/' },
  { id: 'bsc', label: 'BNB Smart Chain', node: 'bsc', symbol: 'BNB', coin: 'binancecoin', explorer: 'https://bscscan.com/address/' },
  { id: 'avalanche', label: 'Avalanche', node: 'avalanche-c-chain', symbol: 'AVAX', coin: 'avalanche-2', explorer: 'https://snowtrace.io/address/' },
  { id: 'gnosis', label: 'Gnosis', node: 'gnosis', symbol: 'xDAI', coin: 'xdai', explorer: 'https://gnosisscan.io/address/' },
];

const fmtAmount = (n, symbol, digits = 6) => (n === undefined || n === null || Number.isNaN(n) ? undefined : `${Number(n.toFixed(digits)).toLocaleString('en-US', { maximumFractionDigits: digits })} ${symbol}`);
const fmtTime = (iso8601) => `${iso8601.slice(0, 10)} ${iso8601.slice(11, 16)} UTC`;
const shortAddress = (a) => `${a.slice(0, 8)}…${a.slice(-6)}`;
const fmtUsd = (n) => (n === undefined || n === null || Number.isNaN(n) ? undefined : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

const two = (n) => String(n).padStart(2, '0');
function byHour(dates) {
  const hours = Array(24).fill(0);
  for (const t of dates) {
    const d = new Date(t);
    if (!Number.isNaN(d.getTime())) hours[d.getUTCHours()]++;
  }
  return hours;
}

/** A rough time zone from the quietest 6 hours of the day, or null when the pattern is too weak to say anything. */
export function guessZone(hours) {
  const total = hours.reduce((a, b) => a + b, 0);
  const windows = hours.map((_, s) => [0, 1, 2, 3, 4, 5].reduce((n, k) => n + hours[(s + k) % 24], 0));
  const least = Math.min(...windows);
  if (total < 25 || least / total >= 0.08) return null;
  // Neighbouring windows can be equally quiet: find the longest such run and use its middle.
  const run = (s) => (windows[s] === least ? [...Array(24).keys()].findIndex((k) => windows[(s + k) % 24] !== least) : 0);
  const from = windows.reduce((best, _, s) => (run(s) > run(best) ? s : best), 0);
  const extra = run(from) - 1;
  // Assume the middle of the quietest stretch is about 03:30 local time.
  let offset = Math.ceil(3 - (from + (extra + 6) / 2));
  while (offset < -11) offset += 24;
  return { from, to: (from + extra + 6) % 24, offset, confidence: total >= 60 && least / total < 0.03 ? 'medium' : 'low' };
}

/**
 * When the wallet is used, by UTC hour. Anyone can pay a wallet at any time, so only what the owner sent
 * says something about the owner's day. "sent" is left out for chains that do not say who sent what.
 */
export function activity(all, sent = []) {
  const own = sent.length >= 8;
  const hours = byHour(own ? sent : all);
  if (hours.reduce((a, b) => a + b, 0) < 8) return { extra: {} };
  const zone = own && guessZone(hours);
  return {
    extra: {
      'Most active hour (UTC)': own ? `${two(hours.indexOf(Math.max(...hours)))}:00` : undefined,
      'Possible time zone': zone ? `About UTC${zone.offset >= 0 ? '+' : ''}${zone.offset} (${zone.confidence} confidence, from ${sent.length} sent transactions)` : undefined,
    },
    chart: {
      type: 'hours',
      label: own ? 'Sent transactions by hour (UTC)' : 'Transactions by hour (UTC)',
      values: hours,
      note: zone ? `Quietest from ${two(zone.from)}:00 to ${two(zone.to)}:00 UTC` : own ? undefined : 'Includes payments received, which do not show when the owner is active',
    },
  };
}

let priceCache = { at: 0, data: null };
async function prices(http) {
  if (priceCache.data && Date.now() - priceCache.at < 10 * 60e3) return priceCache.data;
  const d = await http
    .json('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,litecoin,dogecoin,tron,solana,ethereum,polygon-ecosystem-token,binancecoin,avalanche-2,xdai&vs_currencies=usd', { timeout: 10000 })
    .catch(() => null);
  if (d) priceCache = { at: Date.now(), data: d };
  return d || {};
}

const ensCache = new Map();
/**
 * Look up an ENS name or an EVM address.
 * Returns { address, ens }, or null when the name is not registered. Throws when a name cannot be looked up,
 * so that a check which depends on the address is reported as failed rather than as clear.
 */
export async function resolveEvm(query, http) {
  const q = query.toLowerCase();
  const isAddress = /^0x[0-9a-f]{40}$/.test(q);
  if (!isAddress && !/\.eth$/.test(q)) return null;
  if (!ensCache.has(q)) {
    let r;
    try {
      r = await http.json(`https://api.ensideas.com/ens/resolve/${enc(q)}`, { needs: 'address', timeout: 12000 });
    } catch (err) {
      if (isAddress) return { address: q };
      throw new Error(`Could not look up the ENS name (${err.message})`);
    }
    const address = String(r?.address || '').toLowerCase();
    if (ensCache.size > 2000) ensCache.clear();
    ensCache.set(q, /^0x[0-9a-f]{40}$/.test(address) ? { address, ens: r.name || undefined } : null);
  }
  return ensCache.get(q);
}

/** Balance, number of transactions sent, and whether the address is a contract. */
async function evmChain(chain, address, http) {
  const calls = ['eth_getBalance', 'eth_getTransactionCount', 'eth_getCode'].map((method, id) => ({ jsonrpc: '2.0', id, method, params: [address, 'latest'] }));
  const r = await http.json(`https://${chain.node}-rpc.publicnode.com`, { method: 'POST', body: calls, timeout: 12000 });
  const answer = (id) => (Array.isArray(r) ? r.find((x) => x.id === id)?.result : undefined);
  if (typeof answer(0) !== 'string') throw new Error(`No answer from the ${chain.label} node`);
  const code = answer(2) || '0x';
  return {
    chain,
    balance: Number(BigInt(answer(0)) / 10n ** 9n) / 1e9,
    sent: Number.parseInt(answer(1), 16) || 0,
    contract: code !== '0x' && !code.startsWith('0xef0100'), // 0xef0100 marks a normal wallet that borrows a contract's code
  };
}

// Ethplorer indexes Ethereum mainnet. "freekey" is its public key for light use.
const ethplorer = (path, needs, http, env, extra = '') => http.json(`https://api.ethplorer.io/${path}?apiKey=${enc(env.ETHPLORER_API_KEY || 'freekey')}${extra}`, { needs, timeout: 15000, cacheTtl: 5 * 60e3, maxBytes: 12_000_000 });

export default [
  {
    id: 'evm-wallet',
    name: 'Ethereum and compatible chains',
    category: 'Crypto',
    kind: 'analysis',
    types: ['wallet'],
    timeout: 30000,
    test: { positive: '0x000000000000000000000000000000000000dead', negative: 'qzxv8k2m9wplt.eth' },
    async run({ query, http, env }) {
      const w = walletChain(query);
      if (!w || !['evm', 'ens'].includes(w.chain)) return null;
      const res = await resolveEvm(query, http);
      if (!res) return null;
      const { address, ens } = res;
      const [chains, px, info, txs] = await Promise.all([
        Promise.all(EVM_CHAINS.map((c) => evmChain(c, address, http).catch(() => null))),
        prices(http),
        ethplorer(`getAddressInfo/${address}`, 'address', http, env).catch(() => undefined),
        ethplorer(`getAddressTransactions/${address}`, Array, http, env, '&limit=100').catch(() => undefined),
      ]);
      const answered = chains.filter(Boolean);
      if (!answered.length && !info) throw new Error('None of the public nodes answered');
      const silent = EVM_CHAINS.filter((_, i) => !chains[i]).map((c) => c.label);
      if (info === undefined || txs === undefined) silent.push(`Ethplorer (${[info === undefined && 'tokens', txs === undefined && 'transactions'].filter(Boolean).join(' and ')})`);
      const used = answered.filter((c) => c.balance > 0 || c.sent > 0 || c.contract);
      const usdOf = (c) => (px[c.chain.coin]?.usd === undefined ? undefined : c.balance * px[c.chain.coin].usd);

      // Prices of barely traded tokens are easy to fake, so only tokens with real trading are given a value.
      const tokens = (info?.tokens || [])
        .map((t) => {
          const i = t.tokenInfo || {};
          const amount = Number(t.rawBalance ?? t.balance) / 10 ** Number(i.decimals || 0);
          const traded = i.price && i.price.rate > 0 && (i.price.volume24h || 0) > 10_000 && (i.price.marketCapUsd || 0) > 1_000_000;
          return { symbol: i.symbol, name: i.name, amount, usd: traded ? amount * i.price.rate : 0 };
        })
        .filter((t) => t.symbol && t.usd >= 1)
        .sort((a, b) => b.usd - a.usd);

      const list = (Array.isArray(txs) ? txs : []).filter((t) => t.timestamp);
      const at = (t) => new Date(t.timestamp * 1000).toISOString();
      const other = (t) => (String(t.from).toLowerCase() === address ? t.to : t.from);
      const dates = list.map(at).sort();
      const contacts = new Map();
      for (const t of list) if (other(t) && other(t).toLowerCase() !== address) contacts.set(other(t).toLowerCase(), (contacts.get(other(t).toLowerCase()) || 0) + 1);
      const top = [...contacts].sort((a, b) => b[1] - a[1]).slice(0, 5);
      const names = await Promise.all(top.map(([a]) => resolveEvm(a, http).then((r) => r?.ens, () => undefined)));
      const act = activity(dates, list.filter((t) => String(t.from).toLowerCase() === address).map(at));

      const eth = answered.find((c) => c.chain.id === 'ethereum') || { chain: EVM_CHAINS[0], balance: info?.ETH?.balance || 0, sent: undefined, contract: Boolean(info?.contractInfo) };
      const total = used.reduce((n, c) => n + (usdOf(c) || 0), 0);
      const tokenTotal = tokens.reduce((n, t) => n + t.usd, 0);
      if (!used.length && !list.length && !tokens.length) {
        if (silent.length) throw new Error(`Not found on the networks that answered. No answer from ${silent.join(', ')}`);
        return null;
      }
      const main = {
        id: address,
        name: ens || info?.tokenInfo?.name,
        profile_url: `${eth.chain.explorer}${address}`,
        last_seen: iso(dates[dates.length - 1]),
        extra: {
          Chain: 'Ethereum',
          Address: address,
          'ENS name': ens,
          Balance: fmtAmount(eth.balance, 'ETH'),
          'Balance (USD)': fmtUsd(usdOf(eth)),
          'Tokens (USD, estimate)': tokenTotal ? fmtUsd(tokenTotal) : undefined,
          'Coins on all chains (USD)': used.length > 1 ? fmtUsd(total) : undefined,
          'Active on': used.map((c) => c.chain.label).join(', ') || undefined,
          'No answer from': silent.join(', ') || undefined,
          'Transactions sent': eth.sent,
          'Top tokens': tokens.slice(0, 8).map((t) => `${Number(t.amount.toFixed(4)).toLocaleString('en-US')} ${t.symbol} (${fmtUsd(t.usd)})`).join(', ') || undefined,
          'Most frequent contacts': top.map(([a, n], i) => `${names[i] || shortAddress(a)} (${n})`).join(', ') || undefined,
          Contract: eth.contract || undefined,
          'Contract created': iso(info?.contractInfo?.creationTimestamp),
          'Contract created by': info?.contractInfo?.creatorAddress,
          ...act.extra,
        },
        chart: act.chart,
        table: list.length && {
          title: `Latest ${Math.min(list.length, 25)} Ethereum transactions`,
          columns: ['Date', 'Direction', 'Amount', 'Other address'],
          rows: list.slice(0, 25).map((t) => [fmtTime(at(t)), String(t.from).toLowerCase() === address ? 'Sent' : 'Received', `${fmtAmount(Number(t.value) || 0, 'ETH')}${t.success === false ? ' (failed)' : ''}`, other(t) || 'New contract']),
        },
        tags: [...used.map((c) => c.chain.label), eth.contract && 'Contract', ens && 'ENS name'],
        links: [{ label: 'Etherscan', url: `${eth.chain.explorer}${address}` }, { label: 'Ethplorer', url: `https://ethplorer.io/address/${address}` }],
        pivots: [ens && /\.eth$/i.test(ens) && ens.split('.').length === 2 && { type: 'username', value: ens.replace(/\.eth$/i, ''), label: 'ENS name as username' }, ...top.map(([a], i) => ({ type: 'wallet', value: a, label: names[i] ? `Frequent contact (${names[i]})` : 'Frequent contact' }))],
        events: [info?.contractInfo?.creationTimestamp && { date: iso(info.contractInfo.creationTimestamp), title: 'Contract created' }, dates.length && { date: dates[dates.length - 1], title: 'Latest Ethereum transaction' }],
        raw: { address, ens, chains: answered.map((c) => ({ chain: c.chain.id, balance: c.balance, sent: c.sent, contract: c.contract })), tokens: tokens.slice(0, 25), recent: list.slice(0, 25) },
      };
      const rest = used
        .filter((c) => c.chain.id !== 'ethereum')
        .map((c) => ({
          title: c.chain.label,
          profile_url: `${c.chain.explorer}${address}`,
          extra: { Chain: c.chain.label, Balance: fmtAmount(c.balance, c.chain.symbol), 'Balance (USD)': fmtUsd(usdOf(c)), 'Transactions sent': c.sent, Contract: c.contract || undefined },
          tags: [c.chain.label],
          raw: { chain: c.chain.id, balance: c.balance, sent: c.sent, contract: c.contract },
        }));
      return [main, ...rest];
    },
  },
  {
    id: 'ens-profile',
    name: 'ENS profile',
    category: 'Crypto',
    types: ['wallet'],
    test: { positive: 'vitalik.eth', negative: 'qzxv8k2m9wplt.eth' },
    async run({ query, http }) {
      const w = walletChain(query);
      if (!w || !['evm', 'ens'].includes(w.chain)) return null;
      const d = await http.json(`https://api.ensdata.net/${enc(query)}`, { needs: 'address', notFound: [404] });
      const ens = d?.ens_primary || d?.ens;
      if (!ens) return null;
      const f = d.farcaster || {};
      const handle = (v, host) => (v ? String(v).trim().replace(new RegExp(`^(https?://)?(www\\.)?${host}/@?`, 'i'), '').replace(/^@/, '').replace(/\/$/, '') : undefined);
      const x = handle(d.twitter, '(twitter|x)\\.com');
      const gh = handle(d.github, 'github\\.com');
      return {
        id: d.address,
        name: f.display_name,
        username: ens,
        bio: d.description || f.profile?.bio?.text,
        website: d.url,
        email: /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(d.email || '') ? d.email : undefined,
        location: d.location,
        picture_url: d.avatar_url || f.pfp_url,
        banner_url: d.header,
        profile_url: `https://app.ens.domains/${ens}`,
        extra: { 'X/Twitter': x, GitHub: gh, Farcaster: f.username, 'Farcaster followers': f.follower_count, Discord: d.discord, Telegram: d.telegram, 'Name expires': iso(d.expiry_date), Note: 'The owner of the name writes these details, and nobody checks them.' },
        tags: ['ENS name', f.username && 'Farcaster'],
        links: [x && { label: 'X/Twitter', url: `https://x.com/${enc(x)}` }, gh && { label: 'GitHub', url: `https://github.com/${enc(gh)}` }, f.username && { label: 'Farcaster', url: `https://farcaster.xyz/${enc(f.username)}` }],
        pivots: [x && { type: 'username', value: x, label: 'X/Twitter' }, gh && { type: 'username', value: gh, label: 'GitHub' }, f.username && !f.username.includes('.') && { type: 'username', value: f.username, label: 'Farcaster' }, ...(f.verified_addresses?.eth_addresses || []).filter((a) => a.toLowerCase() !== String(d.address).toLowerCase()).slice(0, 5).map((a) => ({ type: 'wallet', value: a, label: 'Same Farcaster account' }))],
        events: [f.registered_at && { date: f.registered_at, title: 'Farcaster account registered' }],
        raw: d,
      };
    },
    noUsernamePivot: true,
  },
  {
    id: 'bitcoin',
    name: 'Bitcoin',
    category: 'Crypto',
    kind: 'analysis',
    types: ['wallet'],
    test: { positive: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa' },
    async run({ query, http }) {
      if (walletChain(query)?.chain !== 'btc') return null;
      const a = await http.json(`https://mempool.space/api/address/${enc(query)}`, { needs: 'chain_stats', notFound: [400, 404] });
      if (!a || !a.chain_stats) return null;
      const cs = a.chain_stats;
      const ms = a.mempool_stats || {};
      if (!cs.tx_count && !ms.tx_count) return null;
      const txs = await http.json(`https://mempool.space/api/address/${enc(query)}/txs`, { needs: Array }).catch(() => []);
      const dates = (txs || []).map((t) => t.status?.block_time && t.status.block_time * 1000).filter(Boolean).sort((x, y) => x - y).map((t) => new Date(t).toISOString());
      const balance = (cs.funded_txo_sum - cs.spent_txo_sum) / 1e8;
      const px = (await prices(http)).bitcoin?.usd;
      const complete = cs.tx_count <= (txs || []).length;
      const net = (t) => ((t.vout || []).reduce((n, o) => n + (o.scriptpubkey_address === query ? o.value : 0), 0) - (t.vin || []).reduce((n, i) => n + (i.prevout?.scriptpubkey_address === query ? i.prevout.value : 0), 0)) / 1e8;
      const act = activity(dates, (txs || []).filter((t) => t.status?.block_time && net(t) < 0).map((t) => t.status.block_time * 1000));
      return {
        id: query,
        profile_url: `https://mempool.space/address/${query}`,
        creation_date: complete ? iso(dates[0]) : undefined,
        last_seen: iso(dates[dates.length - 1]),
        extra: {
          Chain: 'Bitcoin',
          Balance: fmtAmount(balance, 'BTC', 8),
          'Balance (USD)': px ? fmtUsd(balance * px) : undefined,
          'Total received': fmtAmount(cs.funded_txo_sum / 1e8, 'BTC', 8),
          'Total sent': fmtAmount(cs.spent_txo_sum / 1e8, 'BTC', 8),
          Transactions: cs.tx_count,
          'Unconfirmed transactions': ms.tx_count || undefined,
          'First seen': complete ? iso(dates[0]) : 'Older than the loaded sample',
          ...act.extra,
        },
        chart: act.chart,
        table: txs?.length && {
          title: `Latest ${Math.min(txs.length, 25)} Bitcoin transactions`,
          columns: ['Date', 'Direction', 'Amount', 'Transaction'],
          rows: txs.slice(0, 25).map((t) => [t.status?.block_time ? fmtTime(new Date(t.status.block_time * 1000).toISOString()) : 'Not confirmed yet', net(t) < 0 ? 'Sent' : 'Received', fmtAmount(Math.abs(net(t)), 'BTC', 8), t.txid]),
        },
        tags: ['Bitcoin', balance > 0 ? 'Holds funds' : 'Empty'],
        links: [
          { label: 'mempool.space', url: `https://mempool.space/address/${query}` },
          { label: 'Blockchair', url: `https://blockchair.com/bitcoin/address/${query}` },
        ],
        events: [complete && dates[0] && { date: dates[0], title: 'First Bitcoin transaction' }, dates.length && { date: dates[dates.length - 1], title: 'Latest Bitcoin transaction' }],
        raw: { address: a, recent: (txs || []).slice(0, 15).map((t) => ({ txid: t.txid, time: t.status?.block_time, fee: t.fee })) },
      };
    },
  },
  {
    id: 'blockcypher',
    name: 'Litecoin / Dogecoin',
    category: 'Crypto',
    kind: 'analysis',
    types: ['wallet'],
    test: { positive: 'DFundmtrigzA6E25Swr2pRe4Eb79bGP8G1' }, // Dogecoin Foundation
    async run({ query, http }) {
      const chain = walletChain(query)?.chain;
      if (!['ltc', 'doge'].includes(chain)) return null;
      const coin = chain === 'ltc' ? { path: 'ltc', symbol: 'LTC', label: 'Litecoin', cg: 'litecoin' } : { path: 'doge', symbol: 'DOGE', label: 'Dogecoin', cg: 'dogecoin' };
      const a = await http.json(`https://api.blockcypher.com/v1/${coin.path}/main/addrs/${enc(query)}?limit=50`, { needs: 'n_tx', notFound: [404, 400] });
      if (!a || (!a.n_tx && !a.unconfirmed_n_tx)) return null;
      const dates = unique((a.txrefs || []).map((t) => t.confirmed)).sort();
      const balance = a.final_balance / 1e8;
      const px = (await prices(http))[coin.cg]?.usd;
      const act = activity(dates, unique((a.txrefs || []).filter((t) => t.tx_input_n >= 0).map((t) => t.confirmed)));
      return {
        id: query,
        profile_url: `https://blockchair.com/${coin.label.toLowerCase()}/address/${query}`,
        last_seen: iso(dates[dates.length - 1]),
        creation_date: a.n_tx <= (a.txrefs || []).length ? iso(dates[0]) : undefined,
        extra: { Chain: coin.label, Balance: fmtAmount(balance, coin.symbol, 8), 'Balance (USD)': px ? fmtUsd(balance * px) : undefined, 'Total received': fmtAmount(a.total_received / 1e8, coin.symbol, 8), 'Total sent': fmtAmount(a.total_sent / 1e8, coin.symbol, 8), Transactions: a.n_tx, ...act.extra },
        chart: act.chart,
        tags: [coin.label],
        raw: { ...a, txrefs: (a.txrefs || []).slice(0, 20) },
      };
    },
  },
  {
    id: 'tron',
    name: 'TRON',
    category: 'Crypto',
    kind: 'analysis',
    types: ['wallet'],
    test: { positive: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' }, // USDT contract
    async run({ query, http }) {
      if (walletChain(query)?.chain !== 'tron') return null;
      const r = await http.json(`https://api.trongrid.io/v1/accounts/${enc(query)}`, { needs: 'data', notFound: [404, 400] });
      const a = r?.data?.[0];
      if (!a) return null;
      const t = await http.json(`https://api.trongrid.io/v1/accounts/${enc(query)}/transactions?limit=100&only_from=true`).catch(() => null);
      const dates = (t?.data || []).map((x) => x.block_timestamp && new Date(x.block_timestamp).toISOString()).filter(Boolean).sort();
      const trx = (a.balance || 0) / 1e6;
      const trc20 = Object.assign({}, ...(a.trc20 || []));
      const usdt = trc20.TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t ? Number(trc20.TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t) / 1e6 : undefined;
      const px = (await prices(http)).tron?.usd;
      const act = activity(dates, dates);
      return {
        id: query,
        profile_url: `https://tronscan.org/#/address/${query}`,
        creation_date: iso(a.create_time),
        last_seen: iso(a.latest_opration_time || dates[dates.length - 1]),
        extra: { Chain: 'TRON', Balance: fmtAmount(trx, 'TRX'), 'Balance (USD)': px ? fmtUsd(trx * px) : undefined, 'USDT (TRC-20)': usdt !== undefined ? fmtAmount(usdt, 'USDT', 2) : undefined, 'TRC-20 tokens held': Object.keys(trc20).length || undefined, ...act.extra },
        chart: act.chart,
        tags: ['TRON', usdt && 'Holds USDT'],
        events: [a.create_time && { date: iso(a.create_time), title: 'TRON account created' }],
        raw: { address: a.address, balance: a.balance, create_time: a.create_time, latest_opration_time: a.latest_opration_time, trc20: a.trc20 },
      };
    },
  },
  {
    id: 'solana',
    name: 'Solana',
    category: 'Crypto',
    kind: 'analysis',
    types: ['wallet'],
    test: { positive: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, // token program
    async run({ query, http }) {
      if (walletChain(query)?.chain !== 'sol') return null;
      const rpc = (method, params) => http.search('https://api.mainnet-beta.solana.com', { needs: 'jsonrpc', method: 'POST', body: { jsonrpc: '2.0', id: 1, method, params } });
      const [bal, sigs] = await Promise.all([rpc('getBalance', [query]), rpc('getSignaturesForAddress', [query, { limit: 100 }]).catch(() => null)]);
      if (bal?.error) {
        if (bal.error.code === -32602) return null; // not a Solana address after all
        throw new Error(`The Solana node refused: ${bal.error.message}`);
      }
      const lamports = bal?.result?.value || 0;
      const list = sigs?.result || [];
      if (!lamports && !list.length) {
        if (!sigs?.result) throw new Error('The Solana node did not list the transactions');
        return null;
      }
      const dates = list.map((s) => s.blockTime && new Date(s.blockTime * 1000).toISOString()).filter(Boolean).sort();
      const sol = lamports / 1e9;
      const px = (await prices(http)).solana?.usd;
      const act = activity(dates);
      return {
        id: query,
        profile_url: `https://solscan.io/account/${query}`,
        last_seen: iso(dates[dates.length - 1]),
        creation_date: list.length < 100 ? iso(dates[0]) : undefined,
        extra: { Chain: 'Solana', Balance: fmtAmount(sol, 'SOL'), 'Balance (USD)': px ? fmtUsd(sol * px) : undefined, 'Recent transactions loaded': list.length, 'Failed transactions': list.filter((s) => s.err).length || undefined, ...act.extra },
        chart: act.chart,
        tags: ['Solana'],
        raw: { lamports, signatures: list.slice(0, 20) },
      };
    },
  },
  {
    id: 'ofac-crypto',
    name: 'OFAC sanctions list',
    category: 'Screening',
    kind: 'analysis',
    types: ['wallet'],
    test: { positive: '0x098b716b8aaf21512996dc57eb0615e2383e2f96' },
    async run({ query, http }) {
      const addr = /\.eth$/i.test(query) ? (await resolveEvm(query, http))?.address : query.trim();
      if (!addr) return null; // the name is not registered
      const lists = await sanctionsLists(http);
      if (!lists.size) throw new Error('Could not load the sanctions lists');
      const hit = lists.get(addr.toLowerCase());
      if (!hit) return null;
      return {
        id: addr,
        extra: { Sanctioned: true, List: 'US Treasury OFAC SDN list', Asset: hit },
        tags: ['OFAC sanctioned'],
        links: [{ label: 'OFAC sanctions search', url: 'https://sanctionssearch.ofac.treas.gov/' }],
        raw: { address: addr, asset: hit },
      };
    },
  },
];

// Public mirror of the OFAC SDN digital-currency addresses, split per asset (github.com/0xB10C).
let sanctionsCache = { at: 0, map: new Map() };
async function sanctionsLists(http) {
  if (sanctionsCache.map.size && Date.now() - sanctionsCache.at < 12 * 3600e3) return sanctionsCache.map;
  const assets = ['ARB', 'BCH', 'BSC', 'BSV', 'BTG', 'DASH', 'ETC', 'ETH', 'LTC', 'SOL', 'TRX', 'USDC', 'USDT', 'XBT', 'XMR', 'XRP', 'XVG', 'ZEC'];
  const map = new Map();
  await Promise.all(
    assets.map(async (a) => {
      const r = await http.text(`https://raw.githubusercontent.com/0xB10C/ofac-sanctioned-digital-currency-addresses/lists/sanctioned_addresses_${a}.txt`, { timeout: 15000 }); // a list that fails to load must stop the check
      const listed = (r?.text || '').split(/\s+/).filter((v) => /^[a-z0-9]{20,}$/i.test(v));
      if (!listed.length) throw new Error(`The sanctions list for ${a} could not be read`);
      for (const v of listed) map.set(v.toLowerCase(), a);
    }),
  );
  if (map.size) sanctionsCache = { at: Date.now(), map };
  return map;
}
