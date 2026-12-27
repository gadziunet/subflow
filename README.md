<p align="center"><img src="docs/banner.svg" alt="SubFlow 2.0 — tłumaczenie napisów na własnym serwerze" width="100%"></p>

# SubFlow

[English installation guide](docs/installation.md) · [Polska instrukcja instalacji](docs/instalacja.md) · [Docker Compose](docker-compose.yml)

Tłumaczenie napisów SRT, ASS, SSA i VTT przez wybranego dostawcę: Scaleway AI, OpenAI, dowolne API zgodne z OpenAI (np. Ollama), Gemini, DeepL, Google Cloud Translation albo własny LibreTranslate. Aplikacja do samodzielnego hostowania, dla jednego właściciela, z własnymi kluczami API.

> **Status: 2.0.0 — wersja stabilna.** Znane ograniczenia: `docs/v2/etap-5-raport.md`. Licencja MIT.

## Co działa

- Przegląd: zadania, zużycie, budżet, stan folderów i diagnostyka w jednym miejscu.
- Tłumaczenie do 50 plików naraz (do 500 KB każdy), przeciąganie plików, wybór kodowania dla plików spoza UTF-8 (np. Windows-1250).
- Nazwy wyników: sufiks (`.PL`, `_Polish`, zamiana `.en` na `.pl`) albo szablon `{name}.{lang}` ze zmiennymi `{name}`, `{lang}`, `{source}`, `{engine}`; podgląd na żywo i własna nazwa dla każdego pliku.
- Konwersja SRT ↔ ASS ↔ VTT (tylko gdy ją wybierzesz, z ostrzeżeniem o utracie stylów ASS) i napisy dwujęzyczne (tłumaczenie nad oryginałem).
- Wynik w UTF-8 z BOM — poprawne polskie znaki w odtwarzaczach i telewizorach. Pobieranie pojedynczo lub jako ZIP.
- Trwała kolejka zadań z postępem na żywo (SSE, a bez niego odświeżanie co 2 s), historia, ponawianie błędów, edytor wyniku.
- Limity kosztów w walucie: na zadanie, dzień i miesiąc. Przed każdym zapytaniem rezerwowany jest jego maksymalny koszt; gdy się nie mieści, zadanie zostaje wstrzymane z podanym powodem. Tryb ścisły wstrzymuje też modele bez ceny.
- Dostawcy i klucze API w panelu ustawień: klucz szyfrowany na serwerze, nigdy nie wraca do przeglądarki. Test połączenia sprawdza klucz i pobiera listę modeli bez płatnego tłumaczenia.
- Dialogi z tagami i w kilku liniach tłumaczone jako całość; formatowanie, czasy i rysunki ASS wracają bez zmian. Kontekst poprzednich dialogów.
- Zapis postępu po każdej partii, pauza i wznawianie, ponawianie tylko błędnych dialogów, kilka plików równolegle.
- Parametry modelu i własny prompt w panelu, zakładka Silnik, płatny test próbki.
- Wykorzystanie API: tokeny i szacowany koszt według Twojego cennika.
- Prowadzenie krok po kroku: w Folderach (wybór folderów → skan → odcinki → ustawienia → podsumowanie z kosztem) i w Tłumaczeniu plików (pliki → ustawienia → podsumowanie i start) widać zawsze jeden etap, a płatne zapytania zaczynają się dopiero po potwierdzeniu na ostatnim.
- Foldery z filmami: skan napisów osadzonych i obok pliku, statusy PL dla odcinków i folderów, dry run z wyceną, zapis napisów obok filmu bez nadpisywania czegokolwiek.
- Edytor dialogów z wyszukiwaniem i zamianą, wersjami i walidacją; słowniki postaci i terminów z importem i eksportem CSV; profile tłumaczeń (z nazewnictwem i formatem); opcjonalna pamięć tłumaczeń.
- Kopia zapasowa w panelu: kopia bazy do pobrania oraz eksport i import konfiguracji (klucze API opcjonalnie, zaszyfrowane Twoim hasłem).
- Ochrona połączeń wychodzących: adresy prywatne i zwykłe http są blokowane (także po DNS), przekierowania nie są wykonywane; lokalne serwisy dopuszczasz jawnie przez `ALLOW_PRIVATE_HOSTS`.
- Opcjonalne odświeżanie Emby po zapisie napisów (Ustawienia → Emby).
- Interfejs po polsku i angielsku, motyw jasny, ciemny lub systemowy.
- Jeden właściciel, bez rejestracji. Logowanie z ochroną CSRF i limitem prób.

## Instalacja (Docker Compose)

**Kopiuj i wklej** gotowy [docker-compose.yml](docker-compose.yml) do edytora stacka (Portainer, Stackmoor, Docker Compose Manager). Plik używa publicznego obrazu `ghcr.io/gadziunet/subflow:latest` (najnowsze stabilne wydanie; `edge` to bieżąca wersja z `main`); nie trzeba pobierać kodu ani budować obrazu.

Ustaw zmienne środowiskowe stacka albo lokalny `.env`:

- `APP_SECRET` — losowy sekret z `openssl rand -hex 32` (nie zmieniaj po instalacji).
- `ADMIN_PASSWORD` — hasło właściciela, min. 12 znaków, wymagane przy pierwszym starcie.
- Opcjonalnie `BIND_ADDRESS=0.0.0.0` dla dostępu z zaufanej sieci LAN (ogranicz dostęp firewallem).

Uruchom stack przez Deploy lub `docker compose up -d`. Domyślnie aplikacja jest dostępna na hoście pod `http://127.0.0.1:8080`. Zaloguj się jako `admin` (lub `ADMIN_USER`), potem dodaj dostawcę w **Ustawienia → Dostawcy**.

- Konfiguracja przykładowa: [`.env.example`](.env.example). Zmienne są przekazywane w sekcji `environment` pliku compose. Plik `.env` nie jest wymagany, jeżeli ustawiasz wartości w edytorze stacka.
- `ADMIN_PASSWORD` jest potrzebne tylko przy pierwszym starcie. Później hasło zmieniasz w **Ustawienia → Bezpieczeństwo**.
- Klucze API są opcjonalne w zmiennych startowych; później ustawiasz je w panelu. Lokalną Ollamę, LibreTranslate lub Emby dopuszczasz jawnie przez `ALLOW_PRIVATE_HOSTS`.
- Unraid: gotowy szablon [`unraid/subflow.xml`](unraid/subflow.xml).
- Instrukcja po polsku: [`docs/instalacja.md`](docs/instalacja.md). English guide: [`docs/installation.md`](docs/installation.md).

### Za reverse proxy z HTTPS

W `.env`:

```
SECURE_COOKIE=true
TRUSTED_PROXY=172.18.0.1
```

`TRUSTED_PROXY` to adres IP proxy widziany przez kontener. Tylko od niego aplikacja przyjmuje `X-Forwarded-For`, dzięki czemu limit prób logowania działa osobno dla każdego klienta.

### Foldery z filmami

1. Podepnij folder w `docker-compose.yml` pod `/media`, np. `- /srv/multimedia:/media`. W zakładce **Foldery** pojawi się jako „Multimedia” ze wszystkimi podfolderami — nic więcej nie trzeba ustawiać.
2. Kilka osobnych folderów: podepnij każdy pod własną ścieżkę (np. `/seriale`, `/filmy`) i wpisz je w `.env`: `MEDIA_ROOTS=Seriale=/seriale,Filmy=/filmy`. `MEDIA_ROOTS` zastępuje automatyczny folder `/media`.
3. Proces w kontenerze działa jako `PUID:PGID` z `.env` (domyślnie `1000:1000`). Żeby zapisywać napisy obok filmów, ten użytkownik lub jego grupa musi mieć prawo zapisu w folderze (np. `chown -R 1000:1000 /srv/multimedia` albo wspólna grupa). Nie używaj `chmod 777`. Bez prawa zapisu skanowanie działa, a wynik pobierzesz z historii.
4. `docker compose up -d`, potem zakładka **Foldery**.

Jak to działa:
- **Skanowanie** tylko czyta pliki (ffprobe dla napisów osadzonych, pliki `.srt/.ass/.ssa/.vtt` obok filmu). Nic nie wysyła i nic nie kosztuje. Nie ma automatycznego skanowania ani obserwowania folderów.
- **Statusy**: Ma PL, Tylko PL forced, Brak PL (jest źródło EN), Brak źródła EN, Niepewne (np. brak kodu języka albo plik `.pl.srt` z angielskim tekstem), Błąd odczytu, W tłumaczeniu. Domyślnie zaznaczone do tłumaczenia są tylko odcinki „Brak PL”.
- **Podsumowanie (dry run)** wyciąga napisy źródłowe, liczy znaki, szacuje tokeny i koszt oraz pokazuje, co zostanie pominięte. Tłumaczenie startuje dopiero po potwierdzeniu.
- **Zapis**: `Film.pl.srt` (lub nazwa z szablonu, w wybranym formacie) obok filmu, przez plik tymczasowy, bez nadpisywania. Jeśli plik o tej nazwie pojawi się w międzyczasie, nie zostanie ruszony, a wynik pobierzesz z historii. Pliki wideo i napisy źródłowe nigdy nie są zmieniane.
- Napisy obrazkowe (PGS, VobSub) są pokazywane, ale nie da się ich tłumaczyć bez OCR.

### Emby (opcjonalnie)

Ustawienia → Emby: adres serwera, klucz API (Emby → Panel → Klucze API), test połączenia. Tryb „tylko zmienione pliki” wysyła do Emby ścieżkę nowego pliku napisów (`/Library/Media/Updated`), więc wymaga mapowania: ścieżka folderu w SubFlow → ta sama ścieżka widziana przez Emby (np. `/media/seriale` → `/mnt/media/seriale`). Bez mapowania odświeżana jest cała biblioteka (`/Library/Refresh`). Odświeżenie może być automatyczne po zapisie albo ręczne przyciskiem w zakładce Foldery.

### Dane i kopia zapasowa

Baza SQLite jest w wolumenie `subflow-data` (w kontenerze `/data/subflow.sqlite`).

- **Ustawienia → Kopia zapasowa → Utwórz kopię teraz**: spójna kopia bazy w trakcie działania (SQLite `VACUUM INTO`, sprawdzana `integrity_check`), do pobrania z panelu. Kopie leżą w `/data/backup/`. Przed każdą migracją schematu aplikacja robi kopię sama.
- **Eksport konfiguracji** (plik JSON): ustawienia, dostawcy, profile, słowniki, cenniki, Emby — bez historii zadań. Klucze API tylko po zaznaczeniu opcji, zaszyfrowane Twoim hasłem (min. 12 znaków, scrypt + AES-256-GCM). Taki plik zaimportujesz na innej instancji, nawet z innym `APP_SECRET`. Import najpierw sprawdza cały plik; przy błędzie nic się nie zmienia.
- Kopia całego wolumenu przy zatrzymanej aplikacji:

```sh
docker compose stop
docker run --rm -v subflow_subflow-data:/data -v "$PWD":/backup alpine tar czf /backup/subflow-data.tgz -C /data .
docker compose start
```

Przywrócenie bazy z kopii z panelu:

```sh
docker compose stop
docker compose cp ./subflow-manual-RRRRMMDD-GGMMSS.sqlite subflow:/data/subflow.sqlite
docker compose run --rm --entrypoint sh subflow -c 'rm -f /data/subflow.sqlite-wal /data/subflow.sqlite-shm'
docker compose start
```

Klucze API w kopii bazy odczyta tylko instancja z tym samym `APP_SECRET`. Usunięcie historii nie gwarantuje fizycznego wymazania danych z kopii i z pliku WAL SQLite.

## Aktualizacja

```sh
docker compose pull
docker compose up -d
docker compose logs -f     # migracje schematu i kopia przed nimi są widoczne w logu
```

Deweloperzy pracujący na lokalnym kodzie: po `git pull` uruchom `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

## Aktualizacja z 1.x

1. Zrób kopię danych (patrz wyżej).
2. Wersja 1.x trzymała dane w `/app/data`, 2.0 w `/data`. W `docker-compose.yml` podepnij stary wolumen pod nową ścieżkę, np. `- subflow-data:/data`. Kopiowanie plików nie jest potrzebne.
3. Zostaw ten sam `APP_SECRET`. `ADMIN_PASSWORD` nie jest już wymagane.
4. Uruchom 2.0. Przy pierwszym starcie aplikacja:
   - zapisuje kopię bazy jako `/data/backup/subflow-v1-RRRRMMDD-GGMMSS.sqlite`,
   - robi migrację w jednej transakcji (przy błędzie nic nie zostaje zmienione),
   - konto admina staje się właścicielem, wszyscy są wylogowani,
   - konta innych użytkowników i ich zadania zostają w bazie, ale nie są dostępne w panelu. Nic nie jest usuwane automatycznie,
   - klucze API z `.env` stają się dostawcami w panelu.

### Powrót do 1.x

```sh
docker compose stop
# w wolumenie: skopiuj /data/backup/subflow-v1-….sqlite jako /data/subflow.sqlite
# i usuń /data/subflow.sqlite-wal oraz /data/subflow.sqlite-shm
# potem uruchom obraz ghcr.io/gadziunet/subflow:1.0.7 z danymi w /app/data
```

## Ograniczenia tej wersji

- Limit budżetu działa w SubFlow, nie u dostawcy: faktura może się różnić (opóźnione rozliczenia, zużycie spoza aplikacji). Dostawcy bez danych o zużyciu (DeepL, Google, LibreTranslate) są liczeni po znakach albo szacunkowo.
- Słowniki działają tylko z modelami AI; DeepL, Google i LibreTranslate je pomijają.
- Restart w trakcie zapytania może powtórzyć jedną partię (i jej koszt) — zapisane partie nie są powtarzane.
- Integracja z Emby sprawdzona tylko na symulowanym serwerze.
- Język osadzonych napisów jest brany z metadanych pliku (bez analizy treści); napisy bez kodu języka mają status „Niepewne”.
- Obraz Docker nie był jeszcze testowany na prawdziwym serwerze, NAS ani z montowaniem SMB/NFS. CI buduje obrazy AMD64 i ARM64 i uruchamia test Docker Compose na AMD64. Obraz ARM64 nie był uruchamiany.
- Prawdziwe API dostawców i prawdziwe Emby nie były testowane w ramach bety (tylko serwery symulowane).
- Przy wielu replikach kolejka nie działa poprawnie — uruchamiaj jeden kontener.

## Rozwój

Wymagany Node.js 24. Bez zależności npm (plik `package-lock.json` jest pusty i blokuje to założenie).

```sh
npm test
ALLOW_PRIVATE_HOSTS=127.0.0.1 APP_SECRET=$(openssl rand -hex 32) ADMIN_PASSWORD=haslo-testowe-123 DATA_DIR=./data npm start
```

Struktura: `src/server/` (API, baza, kolejka, dostawcy, parser), `src/web/` (interfejs bez kroku budowania), `test/`.

## Obraz Docker i wydania

GitHub Actions (`.github/workflows/docker.yml`) uruchamia testy, test Docker Compose (start, healthcheck, trwałość wolumenu, proces bez roota) i buduje obraz `ghcr.io/gadziunet/subflow` dla `linux/amd64` i `linux/arm64`: push do `main` daje tag `edge`, tag `x.y.z` (lub `vx.y.z`) tagi `x.y.z` i `latest` oraz wydanie na GitHubie z opisem z `CHANGELOG.md` oraz archiwum ZIP z kodem. Wersje z myślnikiem (np. `2.0.0-beta.1`) są oznaczane jako przedpremierowe i nie zmieniają tagu `latest`. Przed wydaniem podbij wersję w `package.json` — Actions sprawdzi zgodność z tagiem.

Dokumentacja API: [`docs/api/openapi.yaml`](docs/api/openapi.yaml). Zgłaszanie problemów bezpieczeństwa: [`SECURITY.md`](SECURITY.md).

## Dostawcy — dokumentacja

- Scaleway Generative APIs: https://www.scaleway.com/en/docs/generative-apis/
- OpenAI: https://platform.openai.com/docs/
- Gemini: https://ai.google.dev/gemini-api/docs
- DeepL: https://developers.deepl.com/
- Google Cloud Translation: https://cloud.google.com/translate/docs
- LibreTranslate: https://docs.libretranslate.com/

Koszt tłumaczenia rozlicza dostawca. Dialogi są wysyłane do wybranego dostawcy — tłumacz tylko materiały, do których masz prawa.
