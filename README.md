# sharp-search-node

Rdzeń fetchera [sharp-search](https://github.com/Belluxx/sharp-search) przepisany z Pythona
(`src/fetch.py`) na Node.js + TypeScript — bez MCP, bez SearXNG, czysty fetcher stron.
Cykl życia: P1 (rdzeń) gotowy; testy jednostkowe i online z nadrzędnego projektu odtworzone
(wyjątek: testy serwera MCP — `Protocol`/`Search`/`Chunks`, `check.sh` — należą do wyłączonego
z tego repo projektu MCP).

## Jak to działa

`fetch(url)` pobiera stronę i zwraca `{"url", "title", "text"}` (Markdown), przechodząc przez
cztery warstwy:

1. **Transport** — [impers](https://github.com/0x7ffffff/impers) (libcurl-impersonate) z
   fingerprintem Safari; własne wiązania koffi dla listy `CONNECT_TO` (pin DNS po sprawdzeniu
   publiczności adresu — SSRF guard). Retry raz na `Weird server reply` po odpowiedziach ≥5 MB.
2. **SSRF guard** (`addresses.ts`) — adresy nie-publiczne (localhost, LAN, link-local, CGNAT,
   multicast…) odrzucane przed wysłaniem żądania, w tym po przekierowaniach; ni HTTP(S) też.
3. **Solver wyzwań** (`challenge.ts` + `resolver/resolver.mjs`) — jeśli strona ma skrypty, ale
   mało treści (może być bot-checkiem udającym stronę), skrypty wykonują się w procesie
   potomnym `node --permission` z `happy-dom` (bez sieci, bez plików, limit pamięci
   `--max-old-space-size=512` i czasu 10 s). Nawigacja, którą skrypty wywołają, jest
   kontynuowana (max `ROUNDS=2`).
4. **Fallbacki** (`fetch.ts`) — gdy strona jest „sparse" (skrypt + mało tekstu + mało linków)
   albo zablokowana (`Blocked`), ponawia z user-agentami podglądów linków Slack/iMessage
   (`AGENTS`); wygrywa najdłuższa treść. Wyłączalne (`FALLBACKS=false`).

Renderer (`markdown.ts`, cheerio/htmlparser2): `<pre>` → bloki kodu, tabele wiersz-po-wierszu
(układające stronę → bloki), `<template>`/React streaming, charsety z nagłówków/BOM/meta
(`charset.ts`, iconv-lite). Stałe parity z `fetch.py`: `SPARSE=1000`, `SPARSE_LINKS=10`,
`ROUNDS=2`, `TIMEOUT=30`, `MAX_BYTES=2 MiB`, `MAX_REDIRECTS=5`.

## API

```ts
import { fetch, fetchIn, fetchRaw, fetchRawIn, AGENTS, FALLBACKS, Unreadable, Blocked } from "sharp-search-node";

const page = await fetch("https://example.com/");        // { url, title, text }
const [page2, sparse] = await fetchIn(session, url, deadline);  // + czy to może być bot-check

// Własna lampka cookie, wstrzykiwana przed pierwszym żądaniem:
await fetch("https://example.com/", { cookies: { session: "abc" } });            // merge (domyślnie)
await fetch("https://example.com/", { cookies: { session: "abc" }, cookieMode: "override" });

// Surowa odpowiedź — status, nagłówki i nieprzetworzone ciało (bez markdownu, solvera i fallbacków):
const raw = await fetchRaw("https://example.com/");      // { url, status, headers, body, truncated }
const raw2 = await fetchRawIn(session, url, deadline, { cookies: { session: "abc" }, cookieMode: "override" });
```

- `fetch(address, deps?)` — strona jako `Page`; rzuca `Unreadable` (błąd odczytu) / `Blocked`
  (bot-check; dziedziczy po `Unreadable`).
- `fetchIn(session, address, deadline, deps?)` — na sesji, którą masz; zwraca `[Page, sparse]`.
- `fetchRaw(address, deps?)` / `fetchRawIn(session, address, deadline, deps?)` — surowa
  odpowiedź `RawPage { url, status, headers, body, truncated }`: ciało HTML (dekodowane charsetem),
  status i nagłówki (lowercase, pierwsza wartość) wprost od serwera. Statusy błędów HTTP
  (403/429/…) są **zwracane jako dane, nie rzucane**; nie ma solve'a ani link-preview
  fallbacków — to miejsce na własną detekcję blokad (nagłówki `x-dd-b` itp., markery w ciele).
  Rzuca `Unreadable` tylko na błędy sieci/SSRF/pętle redirectów. `truncated: true` oznacza, że
  ciało osiągnęło `deps.maxBytes` i odczyt został przerwany (odpowiedź może być dłuższa — np.
  duży osadzony store JSON ucięty w połowie dokumentu); `false`, gdy ciało mieściło się w limicie.
- `deps?: Deps` — wstrzykiwanie zależności (zamiast patchowania modułów jak w Pythonie):
  `isPublic`, `resolve`, `runScripts`, `agents`, `fallbacks`, `timeout`, `challengeSeconds`,
  `cookies`, `cookieMode`, `maxBytes`.
- `cookies` + `cookieMode` — lampka cookie wstrzykiwana do sesji przed pierwszym żądaniem.
  `cookieMode: "merge"` (domyślnie) dopisuje ją do ciasteczek sesji; `"override"` najpierw
  czyści lampkę, więc zostają wyłącznie Twoje ciasteczka. `Set-Cookie` z odpowiedzi (w tym
  ciasteczka solve'a, np. `passed=1`) i tak aktualizuje lampkę w obu trybach.
- `AGENTS`, `FALLBACKS` — stałe fallbacków; `Unreadable`, `Blocked` — klasy błędów.
- Podścieżka `sharp-search-node/markdown` — `pageText(body, url, charset)`, `links(body)`,
  `resolveUrl(base, href)`.
- CLI (po instalacji): `sharp-search-node <url>` — JSON na stdout albo komunikat na stderr
  + exit 1 (parity z `fetch.py`).

Typy: `Page`, `RawPage`, `Deps`, `Step`, `RunScripts` (z `sharp-search-node`).

## Struktura

```
src/
  index.ts            publiczne API pakietu
  cli.ts              CLI (JSON na stdout / błąd na stderr + exit 1)
  fetch/
    transport.ts      sesje impers + wiązania koffi CONNECT_TO
    addresses.ts      SSRF guard (publiczność, DNS pin)
    charset.ts        dekodowanie ciał (nagłówki/BOM/meta)
    markdown.ts       renderer HTML → Markdown (+ links, resolveUrl)
    blocked.ts        rozpoznanie bot-checków (REFUSALS/BOT_CHECKS)
    load.ts           żądanie + limit bajtów + przekierowania
    challenge.ts      solver wyzwań (subprocess --permission)
    fetch.ts          fetchIn + fetch + fallbacki
    raw.ts            fetchRaw + fetchRawIn (surowa odpowiedź: status/headers/ciało)
    constants.ts      stałe parity z fetch.py
    errors.ts         Unreadable / Blocked
    deps.ts           wstrzykiwanie zależności (Deps, Page, Step)
  resolver/
    resolver.mjs      solver happy-dom (bundle esbuild → dist/resolver.cjs)
test/
  unit/               testy jednostkowe (node --test, offline)
  online/             testy na żywym internecie (bots.mjs)
  smoke/              smoke test CLI (smoke-cli.mjs)
```

## Testy

| Zestaw | Polecenie | Zakres |
|---|---|---|
| Jednostkowe | `npm test` | Port `tests/test.py`: Markdown (8), Addresses (3), Fetching (10), Challenge (4) — offline, solver w subprocessie |
| Online | `npm run test:online` | Port `tests/bots.py`: 55 stron za bot-detection (10 systemów), score + lista porażek |
| Smoke CLI | `node test/smoke/smoke-cli.mjs` | 17 stron z RAPORT.md przez CLI (shim `bin`) |

Testy serwera MCP (`Protocol`/`Search`/`Chunks` z `test.py`, `check.sh`) **nie są** portowane —
należą do projektu MCP (wydzielony). Unit testy działają na Windows (Node 24) i w Dockerze
`node:26-slim` (Node 26); wymagają zbudowanego solve'a (`pretest` buduje `dist/resolver.cjs`).

## Instalacja jako zależność git

```sh
npm install github:orcwarrior/sharp-search-node#v0.1.2
```

Na npm 12 konsument musi:
- pozwolić na zależności git: `npm install --allow-git=root …` (albo `allow-git=root` w `.npmrc`);
- zatwierdzić skrypty instalacyjne: `npm install-scripts approve sharp-search-node koffi`
  (bez tego `prepare` nie zbuduje `dist/`).

Na npm 11.19.1 instalacja git-dependency padła na `EALLOWSCRIPTS` (bug: `setEnvs` wycieka
`npm_config_allow_scripts` z warstwy `user` do `process.env`; naprawione w npm 12 przez
`envExport: false`).

Pakiet jest ESM (`"type": "module"`); konsument CommonJS używa `await import("sharp-search-node")`.

## Wymagania

- Node ≥ 22 (testowane na 24 i 26).
- Linux/Docker: pakiet `ca-certificates` (impers nie ma własnego bundle CA).
- Solve na Node 22/24 ma osłabioną izolację sieci (`--permission` nie blokuje `fetch`);
  Node 26 blokuje w pełni — w produkcji zalecany obraz Docker na Node 26.