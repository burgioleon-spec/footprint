# Footprint

Footprint looks up an email address, phone number, username, name, picture, website, IP address, crypto wallet or dark-web keyword in public sources and brings the answers together on one page.

**Use it online: <https://burgioleon-spec.github.io/footprint/>**

There are two versions:

| | On the website | On your computer |
| --- | --- | --- |
| To install | Nothing | [Node.js](https://nodejs.org) 20.12 or newer |
| Sources | 109 | 175, of which 12 need a key |
| Who can open it | Anyone with the address | Only you |
| Where searches are stored | In your browser, on that device | In the `data` folder on your computer |
| Searches while the page is closed | Stop | Go on |
| Use from your own programs | No | Yes |

The website has no server of its own. Your browser asks the sources directly, so whoever runs the website cannot see your searches. Browsers only let a page read the sources that allow it, which is why the website has fewer.

## Start the full version

On Windows, double-click **Footprint.cmd** in this folder. It sets everything up the first time and opens the page in your browser. Close its window to stop Footprint.

On any system you can also run these in this folder, then open <http://localhost:3000>:

```
npm install
npm start
```

Press Ctrl + C to stop it. If PowerShell refuses to run `npm`, type `npm.cmd` instead.

## What is in it

- **Search**: nine kinds of search, up to 15 at once. Results appear as the sources answer.
- **Each search**: a summary, a card for every account or fact, a timeline, a map and the raw data. Save it as a PDF, a spreadsheet (CSV) or JSON.
- **Board**: link people, accounts and places, add notes, and save the chart as a picture.
- **History**: find, reopen or delete earlier searches.
- **Sources**: see every source and switch off the ones you don't want.
- **Settings**: follow-up searches, time limit, colours, privacy and more.
- **API**: run the same searches from your own programs. Open `/#/api` in the full version for examples.

Two marks are worth knowing:

- **Failed** means that a source could not be checked. It never means that nothing was found.
- **Page only** means that Footprint saw a page at that address but could not read whose it is.

## Reach the full version from elsewhere

Only the computer that runs the full version can open it. There are two ways to reach it from elsewhere.

### Open it in a codespace

A codespace is a computer at GitHub that you can borrow to try things out. It can run the full version for a while:

1. On the repository's page choose **Code**, then **Codespaces**, then **Create codespace on main**.
2. Wait a few minutes the first time. If you are asked whether you trust the authors of the files, choose **Trust Folder & Continue**.
3. Footprint starts by itself and opens at an address that ends in `app.github.dev`. If no page opens, click the address on the **Ports** tab.

Only you can open that address, signed in to GitHub, as long as port 3000 stays **Private** in the **Ports** panel. That is how GitHub sets it up.

GitHub gives personal accounts a [free amount of time each month](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces). Codespaces are meant for developing and testing, not for keeping a website online. A codespace stops when you leave it unused. To start it again, choose **Code**, then **Codespaces**, then its name; your saved searches are still there. GitHub deletes it, with those searches, after 30 unused days at most. Expect some more failed sources than at home, because some sites refuse requests from data centres.

### Open it from another device

Make a long random access key:

```
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Put it in a file called `.env` in this folder, then restart Footprint:

```
HOST=0.0.0.0
ACCESS_KEY=your-key-here
```

Now open `http://<address of this computer>:3000` on the other device and sign in with the key. Do this only on a network you trust, because the connection is not encrypted. To put Footprint on the internet, place it behind a service that adds https, and set `TRUST_PROXY=1`.

## Optional keys

163 of the 175 sources work without a key. To add more, copy `.env.example` to `.env`, fill in what you have and restart. Some of these services are free, others charge.

| Setting | What it adds | Where to get it |
| --- | --- | --- |
| `HIBP_API_KEY` | Known data breaches for an email | [Have I Been Pwned](https://haveibeenpwned.com/API/Key) |
| `EMAILREP_API_KEY` | Reputation of an email address | [EmailRep](https://emailrep.io/key) |
| `HUNTER_API_KEY` | Whether an email address can receive mail | [Hunter](https://hunter.io/api) |
| `NUMVERIFY_API_KEY` | Carrier and line type of a phone number | [Numverify](https://numverify.com/) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Carrier and line type of a phone number | [Twilio Lookup](https://www.twilio.com/docs/lookup) |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET` | Reddit profiles | [Reddit apps](https://www.reddit.com/prefs/apps) |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` | Twitch profiles | [Twitch developers](https://dev.twitch.tv/console/apps) |
| `LASTFM_API_KEY` | Last.fm profiles | [Last.fm API](https://www.last.fm/api/account/create) |
| `COMPANIES_HOUSE_API_KEY` | Officers of UK companies | [Companies House](https://developer.company-information.service.gov.uk/) |
| `OPENSANCTIONS_API_KEY` | Sanctions and political exposure | [OpenSanctions](https://www.opensanctions.org/api/) |
| `ABUSEIPDB_API_KEY` | Abuse reports about an IP address | [AbuseIPDB](https://www.abuseipdb.com/api) |
| `VIRUSTOTAL_API_KEY` | Security verdicts on a website or IP address | [VirusTotal](https://docs.virustotal.com/docs/please-give-me-an-api-key) |

These raise the limits of sources that already work: `GITHUB_TOKEN`, `OPENALEX_API_KEY`, `URLSCAN_API_KEY`, `GREYNOISE_API_KEY` and `ETHPLORER_API_KEY`.

`.env` is left out of the repository. Never commit your keys.

## Other settings

These go in `.env` too.

| Setting | What it does | If left out |
| --- | --- | --- |
| `PORT` | The port it listens on | `3000` |
| `HOST` | The network address it listens on | `127.0.0.1`, this computer only |
| `ACCESS_KEY` | Asks for this key before showing anything | No sign-in |
| `ALLOWED_HOSTS` | Extra host names it answers to, separated by commas. Not needed with an access key | `localhost` and IP addresses |
| `TRUST_PROXY` | How many proxies stand in front of it | `0` |
| `DATA_DIR` | Where searches, pictures and the board are stored | The `data` folder |
| `DNS_SERVERS` | DNS servers for domain lookups, separated by commas | Public servers (1.1.1.1 and 8.8.8.8) |

## What leaves your computer

- What you search for goes to the sources that are switched on for that kind of search. They see your IP address.
- Names of websites and mail servers to look up go to a public DNS service, Cloudflare or Google.
- Profile pictures load straight from the sites they are on. You can turn that off in **Settings**.
- Map pictures and the names of places to look up go to OpenStreetMap.
- Pictures you upload are examined here and are not sent anywhere.

## Check the sources

```
npm run selftest
npm run selftest -- github steam
```

This tries the sources of the full version, or only the ones you name, with a public sample. It skips sources whose key is missing, so naming one is also a quick way to check a new key: `npm run selftest -- hibp`. Picture sources and lists of links have no sample. Websites change, so a few sources will fail over time.

## Publish the website

GitHub builds the website again after every change to the `main` branch, with [this recipe](.github/workflows/pages.yml). In a copy of this repository, first choose **Settings**, then **Pages**, and set **Source** to **GitHub Actions**.

`npm run build:pages -- --open` builds it in the folder `dist` and shows it at <http://localhost:3001>. Both versions share their code. [server/in-page](server/in-page) holds what differs, and its `sources.js` lists the sources that the website uses.

## Limits

Footprint is an independent project and is not connected with any commercial search service. It uses public pages, official APIs and open data. It has no private or paid data of its own, no search in forum or dark-web posts, no risk scores for wallets and no face search. It does not find out whether an email address has an account somewhere by trying sign-up or password-reset forms, and it does not try to get past human checks.

## Fair use

Search only where you have a lawful reason, such as checking your own footprint or work you are authorised to do. Privacy laws can apply to what you collect about other people. Accounts that share a name can belong to different people, so check a match before you rely on it.

## Credits

- Icons: [Lucide](https://lucide.dev), ISC and MIT ([licence](licenses/lucide.txt))
- Maps: [Leaflet](https://leafletjs.com), BSD 2-Clause. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL
- Country facts: [mledoze/countries](https://github.com/mledoze/countries), ODbL
- Fonts: Bricolage Grotesque and IBM Plex, SIL Open Font License 1.1
- Data on the website: [OpenSanctions](https://www.opensanctions.org), CC BY-NC 4.0, [PlayerDB](https://playerdb.co) and [ransomwatch](https://github.com/joshhighet/ransomwatch)
- Server: [Express](https://expressjs.com), [libphonenumber-js](https://gitlab.com/catamphetamine/libphonenumber-js) and [exifr](https://github.com/MikeKovarik/exifr), MIT
