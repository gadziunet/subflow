# SubFlow 2.0 — Etap 0: audyt v1, plan migracji, testy bazowe

Stan na 28.11.2026, gałąź `v2`, punkt wyjścia: wersja 1.0.7.

## 1. Podsumowanie

Kod v1 działa i nadaje się na bazę 2.0, ale wymaga przepisania na czytelne moduły. Rdzeń (parser napisów, szyfrowanie kluczy, kolejka w SQLite) można zachować i rozbudować. Pisanie od zera nie jest potrzebne.

Najważniejsze wnioski:

1. **Kod jest zminifikowany** (cały serwer w 36 liniach, frontend w 24). Działa, ale jest trudny do czytania i poprawiania. Etap 1 zaczyna się od rozbicia na moduły z normalnym formatowaniem, bez zmiany działania.
2. **Model użytkowników jest niezgodny ze specyfikacją.** v1 ma konta, rejestrację, panel admina i tryb `public`. 2.0 ma jednego właściciela, bez rejestracji i bez trybu publicznego.
3. **Parser ma dwa błędy i kilka ograniczeń jakości** (sekcja 4). Wszystkie są opisane testami oznaczonymi jako TODO.
4. **Brak wersjonowania schematu bazy.** Tabele tworzy `CREATE TABLE IF NOT EXISTS`, więc nie ma jak bezpiecznie zmienić schematu. Etap 1 dodaje tabelę `schema_migrations`.
5. **Node 22 jest w fazie utrzymania** (wsparcie do kwietnia 2027). Node 24 LTS jest wspierany do kwietnia 2028. Przejście na Node 24 w Etapie 1, po sprawdzeniu `node:sqlite` na tej wersji.

## 2. Co jest w repozytorium

| Plik | Zawartość |
|---|---|
| `server.mjs` | Serwer HTTP (bez frameworka), SQLite, sesje, konta, kolejka, worker, panel admina, API |
| `providers.mjs` | Google, DeepL, OpenAI, Gemini, Scaleway, LibreTranslate |
| `subtitles.mjs` | Parser SRT/ASS/SSA/VTT, podział na porcje, nazwy plików |
| `public/` | Jedna strona: logowanie, pliki, ustawienia, historia, edytor, admin |
| `Dockerfile`, `docker-compose.yml` | Obraz `node:22-alpine`, użytkownik `node`, compose z `read_only`, `cap_drop: ALL`, limitami |
| `.github/workflows/docker.yml` | Testy, obraz w `ghcr.io`, wydania z `CHANGELOG.md` |
| Testy | `subtitles.test.mjs`, `integration.test.mjs`, `test/v1-baseline.test.mjs` |

Brak zależności npm (tylko moduły wbudowane w Node). Brak lockfile, bo nie ma czego blokować.

## 3. Baza danych v1

```
users(id, name UNIQUE, pass, role, disabled)
sessions(token, uid, expires)
jobs(id, uid, created, settings JSON, secret, cancelled)
files(id, job, name, original, result, output, state, progress, error)
usage(uid, day, chars)
```

- Hasła: scrypt z solą — zgodne ze specyfikacją.
- Klucz API zadania: AES-256-GCM, losowy nonce, klucz wyprowadzony z `APP_SECRET` (poza bazą) — zgodne.
- Sesje: token losowy, w bazie tylko hash SHA-256, ciasteczko HttpOnly, SameSite=Strict — zgodne.
- Brak: wersji schematu, indeksów (poza kluczami), stanu partii, tokenów i kosztów, ustawień w bazie.

## 4. Parser napisów — wyniki audytu

Sprawdzone testami w `test/v1-baseline.test.mjs`.

Działa poprawnie:
- SRT z BOM, CRLF, czasy z przecinkiem i kropką, polskie znaki.
- ASS z przecinkami w tekście, linie `Comment` pomijane, sekcje inne niż `[Events]` bez zmian.
- VTT: nagłówek z tytułem, identyfikatory cue, `NOTE`, `STYLE`, ustawienia cue.
- Zła liczba linii od modelu AI: porcja jest dzielona i ponawiana (od 1.0.5).

Błędy:
- **SRT bez pustej linii między cue** — numer następnego cue jest wysyłany do tłumaczenia i może zostać zamieniony. Plik wejściowy jest wtedy niepoprawny, ale takie się zdarzają.
- **ASS z rysunkami `{\p1}`** — współrzędne rysunku są wysyłane do tłumaczenia. Model może je zmienić i zepsuć grafikę.

Ograniczenia jakości:
- **Dialog wielowierszowy tłumaczony linia po linii.** „I think that / we should go.” trafia do modelu jako dwa osobne zdania. Specyfikacja wymaga jednego dialogu z ID.
- **Tekst rozdzielony tagami wysyłany w kawałkach.** „I `<i>`really`</i>` mean it” to trzy osobne pozycje. Specyfikacja wymaga placeholderów dla tagów.
- **Brak kontekstu poprzednich dialogów**, brak ID w odpowiedzi (tylko kolejność w tablicy).
- **Nazwy plików:** pusty sufiks daje nazwę identyczną ze źródłem; kod języka `.en` nie jest zamieniany na `.pl`.

## 5. Serwer i bezpieczeństwo

Dobre i do zachowania:
- Ochrona przed CSRF: odrzucanie żądań `Sec-Fetch-Site: cross-site` i wymóg `Content-Type: application/json` dla zapisu, plus `SameSite=Strict`. W 2.0 dochodzi token CSRF.
- Nagłówki: CSP bez `unsafe-inline`, `nosniff`, `no-referrer`, `frame-ancestors 'none'`.
- Limit rozmiaru żądania (32 MB), limit pliku (500 KB), walidacja nazw.
- Dostęp do zadań tylko dla właściciela (`own()`), nie na podstawie samego ID.

Do zmiany:
- Limit logowania liczony po adresie IP połączenia. Za reverse proxy wszyscy mają ten sam adres. W 2.0: opcjonalne zaufane proxy (`TRUSTED_PROXY`) i limit per konto.
- Dzienny limit znaków liczy też nieudane próby i ponowienia. W 2.0 zastąpi go budżet kosztów z rezerwacją i rozliczeniem rzeczywistego zużycia.
- Worker sprawdza kolejkę co 350 ms, przetwarza jeden plik naraz, a po restarcie zaczyna plik od początku. W 2.0: partie z checkpointem w `job_batches`.
- Postęp dostępny przez odpytywanie co 3 s. W 2.0: SSE z fallbackiem na odpytywanie.
- Klucze API tylko w env (od 1.0.6). W 2.0: w panelu, szyfrowane w bazie, env jako wartości początkowe.

## 6. Frontend

Jedna strona, bez frameworka, CSP bez skryptów inline. Działa: przeciąganie plików, wiele plików, wybór kodowania, UTF-8 z BOM przy zapisie, edytor, ZIP bez zależności, historia, motyw jasny/ciemny (bez zapamiętania).

Brakuje względem specyfikacji: nawigacji między widokami, wersji PL/EN interfejsu, dostępności (focus, etykiety statusów), widoków Foldery, Kolejka, Słowniki, Wykorzystanie API, Ustawienia.

Plan: router po hashu (`#/pliki`, `#/foldery`…), jeden moduł JS na widok, wspólne komponenty (tabela, dialog, pasek postępu), teksty w plikach `i18n/pl.json` i `i18n/en.json`. Bez kroku budowania.

## 7. Plan migracji bazy v1 → 2.0

### Kopia przed migracją (automatyczna)

Przy starcie 2.0, gdy baza ma schemat v1:
1. `VACUUM INTO '/data/backup/subflow-v1-RRRRMMDD-GGMMSS.sqlite'` — spójna kopia w trakcie pracy (sprawdzone na Node 22: kopia przechodzi `integrity_check`).
2. Kopia z `integrity_check` ≠ `ok` zatrzymuje start z komunikatem w logu. Migracja się nie wykonuje.

### Migracja (jedna transakcja)

1. `schema_migrations(version, applied_at)` — wpis `1` oznacza schemat v1 zastany, kolejne numery to migracje 2.0. DDL w SQLite działa w transakcji (sprawdzone: `ROLLBACK` cofa `CREATE TABLE`).
2. **Właściciel:** konto z rolą `admin` staje się właścicielem. Jego zadania i historia przechodzą bez zmian.
3. **Inne konta:** zgodnie ze specyfikacją nie są scalane z właścicielem. Dostają rolę `archived` (nie mogą się logować), ich zadania zostają przypisane do nich. (W Etapie 1 zrealizowane rolą zamiast osobnych tabel `archive_*` — mniej przenoszenia danych, ten sam efekt.) W ustawieniach pojawia się sekcja „Dane z wersji 1.x”: przenieś wybrane zadania do historii albo usuń. Nic nie jest usuwane automatycznie.
4. `files` → `job_files` (nazwy kolumn bez zmian plus `source_kind`), stany: `queued/running/done/error/cancelled` → `queued/running/completed/failed/cancelled`.
5. `jobs.secret` (klucz API zaszyfrowany w zadaniu) zostaje tylko dla zadań v1. Nowe zadania wskazują `provider_connections` i zapisują snapshot profilu bez klucza.
6. `usage(uid, day, chars)` → `usage_events` z jednym zdarzeniem na dzień, oznaczonym jako `source='v1'`.
7. Klucze API z env (`GOOGLE_API_KEY`, `SCALEWAY_API_KEY`…) przy pierwszym starcie tworzą wpisy w `provider_connections`. Przy kolejnych startach env nie nadpisuje ustawień z panelu.
8. Sesje są usuwane — wszyscy logują się ponownie.

### Ścieżka danych

v1 w compose używa `/app/data`, specyfikacja `/data`. 2.0 czyta `DATA_DIR` (domyślnie `/data`). README pokaże, jak przepiąć wolumen bez kopiowania danych.

### Powrót do 1.x (rollback)

1. Zatrzymaj kontener 2.0.
2. Skopiuj plik z `/data/backup/subflow-v1-….sqlite` jako `subflow.sqlite`.
3. Uruchom obraz `ghcr.io/gadziunet/subflow:1.0.7`.

Test migracji i rollbacku na kopii bazy v1 będzie częścią Etapu 1.

## 8. Testy bazowe

Komenda: `npm test` (Node 22.23, wbudowany `node --test`).

| Plik | Wynik |
|---|---|
| `integration.test.mjs` | 1 test, przechodzi (logowanie, rejestracja, izolacja, tłumaczenie przez symulowany LibreTranslate, edycja, restart, blokada konta) |
| `subtitles.test.mjs` | 4 testy, przechodzą |
| `test/v1-baseline.test.mjs` | 10 testów przechodzi, 6 oznaczonych TODO (2 błędy i 4 ograniczenia z sekcji 4) |

Razem: 21 testów, 15 przechodzi, 0 błędów, 6 TODO. Testy TODO celowo się nie udają i są raportowane przez `node --test` jako `# TODO` — po naprawie w 2.0 zostaną odblokowane.

Nie przetestowano w Etapie 0: obrazu Docker (brak demona Dockera w środowisku audytu), prawdziwych API dostawców, przeglądarek mobilnych.

## 9. Etap 1 — zakres

1. Rozbicie kodu na moduły (`src/server/…`, `src/web/…`) bez zmiany działania; testy v1 muszą dalej przechodzić.
2. Node 24 LTS w Dockerfile i CI.
3. `schema_migrations`, kopia przed migracją, migracja v1 opisana wyżej, test migracji i rollbacku.
4. Jeden właściciel: logowanie, zmiana hasła, usunięcie rejestracji, panelu admina i trybu `public`.
5. Ustawienia w bazie (`settings`), dostawcy w panelu (`provider_connections`) z maskowanym kluczem i testem połączenia bez płatnego tłumaczenia.
6. Szkielet nowego interfejsu: nawigacja, widoki Tłumaczenie plików, Historia, Ustawienia; PL/EN.
