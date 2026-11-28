# SubFlow

Tłumaczenie napisów SRT, ASS, SSA i VTT przez wybranego dostawcę: Scaleway AI, OpenAI, dowolne API zgodne z OpenAI (np. Ollama), Gemini, DeepL, Google Cloud Translation albo własny LibreTranslate. Aplikacja do samodzielnego hostowania, dla jednego właściciela, z własnymi kluczami API.

> **Status: 2.0.0-alpha.4.** Wersja rozwojowa (gałąź `v2`). Stabilna wersja to 1.0.7 na gałęzi `main`. Plan i stan prac: `CLAUDE.md`, `docs/v2/`.

## Co działa

- Tłumaczenie do 50 plików naraz (do 500 KB każdy), przeciąganie plików, wybór kodowania dla plików spoza UTF-8 (np. Windows-1250).
- Wynik w UTF-8 z BOM — poprawne polskie znaki w odtwarzaczach i telewizorach. Pobieranie pojedynczo lub jako ZIP.
- Trwała kolejka zadań, historia, ponawianie błędów, edytor wyniku.
- Dostawcy i klucze API w panelu ustawień: klucz szyfrowany na serwerze, nigdy nie wraca do przeglądarki. Test połączenia sprawdza klucz i pobiera listę modeli bez płatnego tłumaczenia.
- Dialogi z tagami i w kilku liniach tłumaczone jako całość; formatowanie, czasy i rysunki ASS wracają bez zmian. Kontekst poprzednich dialogów.
- Zapis postępu po każdej partii, pauza i wznawianie, ponawianie tylko błędnych dialogów, kilka plików równolegle.
- Parametry modelu i własny prompt w panelu, zakładka Silnik, płatny test próbki.
- Wykorzystanie API: tokeny i szacowany koszt według Twojego cennika.
- Foldery z filmami: skan napisów osadzonych i obok pliku, statusy PL dla odcinków i folderów, dry run z wyceną, zapis napisów obok filmu bez nadpisywania czegokolwiek.
- Edytor dialogów z wyszukiwaniem i zamianą, wersjami i walidacją; słowniki postaci i terminów; profile tłumaczeń; opcjonalna pamięć tłumaczeń.
- Opcjonalne odświeżanie Emby po zapisie napisów (Ustawienia → Emby).
- Interfejs po polsku i angielsku, motyw jasny, ciemny lub systemowy.
- Jeden właściciel, bez rejestracji. Logowanie z ochroną CSRF i limitem prób.

## Instalacja (Docker Compose)

```sh
git clone https://github.com/gadziunet/subflow.git
cd subflow
cp .env.example .env
openssl rand -hex 32        # wynik wklej jako APP_SECRET w .env
nano .env                   # ustaw ADMIN_PASSWORD (min. 12 znaków)
docker compose up -d --build
docker compose logs -f
```

Aplikacja działa pod `http://127.0.0.1:8080`. Zaloguj się jako `admin` (lub `ADMIN_USER`) hasłem z `ADMIN_PASSWORD`, potem dodaj dostawcę w **Ustawienia → Dostawcy**.

- `ADMIN_PASSWORD` jest potrzebne tylko przy pierwszym starcie. Później hasło zmieniasz w **Ustawienia → Bezpieczeństwo**.
- Klucze API możesz podać w `.env` (np. `SCALEWAY_API_KEY`). Są wczytywane tylko przy pierwszym starcie, potem panel jest jedynym miejscem ich zmiany.
- Nie zmieniaj `APP_SECRET` po instalacji — zapisane klucze API przestaną się odszyfrowywać.
- Dostęp z sieci lokalnej: `BIND_ADDRESS=0.0.0.0` i ogranicz dostęp firewallem.

### Za reverse proxy z HTTPS

W `.env`:

```
SECURE_COOKIE=true
TRUSTED_PROXY=172.18.0.1
```

`TRUSTED_PROXY` to adres IP proxy widziany przez kontener. Tylko od niego aplikacja przyjmuje `X-Forwarded-For`, dzięki czemu limit prób logowania działa osobno dla każdego klienta.

### Foldery z filmami

1. Podepnij folder w `docker-compose.yml`, np. `- /srv/media/seriale:/media/seriale`.
2. W `.env` ustaw `MEDIA_ROOTS=Seriale=/media/seriale` (kilka folderów rozdziel przecinkami: `Seriale=/media/seriale,Filmy=/media/filmy`).
3. Kontener działa jako użytkownik `node` (UID 1000). Żeby zapisywać napisy obok filmów, ten użytkownik musi mieć prawo zapisu w folderze, np. `chown -R 1000:1000 /srv/media/seriale` albo odpowiednia grupa. Bez prawa zapisu skanowanie działa, a wynik pobierzesz z historii.
4. `docker compose up -d`, potem zakładka **Foldery**.

Jak to działa:
- **Skanowanie** tylko czyta pliki (ffprobe dla napisów osadzonych, pliki `.srt/.ass/.ssa/.vtt` obok filmu). Nic nie wysyła i nic nie kosztuje. Nie ma automatycznego skanowania ani obserwowania folderów.
- **Statusy**: Ma PL, Tylko PL forced, Brak PL (jest źródło EN), Brak źródła EN, Niepewne (np. brak kodu języka albo plik `.pl.srt` z angielskim tekstem), Błąd odczytu, W tłumaczeniu. Domyślnie zaznaczone do tłumaczenia są tylko odcinki „Brak PL”.
- **Podsumowanie (dry run)** wyciąga napisy źródłowe, liczy znaki, szacuje tokeny i koszt oraz pokazuje, co zostanie pominięte. Tłumaczenie startuje dopiero po potwierdzeniu.
- **Zapis**: `Film.pl.srt` obok filmu, przez plik tymczasowy, bez nadpisywania. Jeśli plik o tej nazwie pojawi się w międzyczasie, nie zostanie ruszony, a wynik pobierzesz z historii. Pliki wideo i napisy źródłowe nigdy nie są zmieniane.
- Napisy obrazkowe (PGS, VobSub) są pokazywane, ale nie da się ich tłumaczyć bez OCR.

### Emby (opcjonalnie)

Ustawienia → Emby: adres serwera, klucz API (Emby → Panel → Klucze API), test połączenia. Tryb „tylko zmienione pliki” wysyła do Emby ścieżkę nowego pliku napisów (`/Library/Media/Updated`), więc wymaga mapowania: ścieżka folderu w SubFlow → ta sama ścieżka widziana przez Emby (np. `/media/seriale` → `/mnt/media/seriale`). Bez mapowania odświeżana jest cała biblioteka (`/Library/Refresh`). Odświeżenie może być automatyczne po zapisie albo ręczne przyciskiem w zakładce Foldery.

### Dane i kopia zapasowa

Baza SQLite jest w wolumenie `subflow-data` (w kontenerze `/data`). Kopię najprościej zrobić przy zatrzymanej aplikacji:

```sh
docker compose stop
docker run --rm -v subflow_subflow-data:/data -v "$PWD":/backup alpine tar czf /backup/subflow-data.tgz -C /data .
docker compose start
```

Przed każdą zmianą schematu bazy aplikacja sama robi kopię w `/data/backup/`.

## Aktualizacja z 1.x

1. Zrób kopię danych (patrz wyżej).
2. Wersja 1.x trzymała dane w `/app/data`, 2.0 w `/data`. W `docker-compose.yml` podepnij stary wolumen pod nową ścieżkę, np. `- subflow-data:/data`. Kopiowanie plików nie jest potrzebne.
3. Zostaw ten sam `APP_SECRET`. `ADMIN_PASSWORD` nie jest już wymagane.
4. Uruchom 2.0. Przy pierwszym starcie aplikacja:
   - zapisuje kopię bazy jako `/data/backup/subflow-v1-RRRRMMDD-GGMMSS.sqlite`,
   - robi migrację w jednej transakcji (przy błędzie nic nie zostaje zmienione),
   - konto admina staje się właścicielem, wszyscy są wylogowani,
   - konta innych użytkowników trafiają do **Ustawienia → Dane z 1.x**, skąd przenosisz ich zadania do swojej historii albo je usuwasz. Nic nie jest usuwane automatycznie,
   - klucze API z `.env` stają się dostawcami w panelu.

### Powrót do 1.x

```sh
docker compose stop
# w wolumenie: skopiuj /data/backup/subflow-v1-….sqlite jako /data/subflow.sqlite
# i usuń /data/subflow.sqlite-wal oraz /data/subflow.sqlite-shm
# potem uruchom obraz ghcr.io/gadziunet/subflow:1.0.7 z danymi w /app/data
```

## Ograniczenia tej wersji

- Brak limitów budżetu w walucie (jest dzienny limit znaków i szacunek kosztu przed tłumaczeniem z folderów).
- Słowniki działają tylko z modelami AI; DeepL, Google i LibreTranslate je pomijają.
- Restart w trakcie zapytania może powtórzyć jedną partię (i jej koszt) — zapisane partie nie są powtarzane.
- Postęp odświeżany co 2 s (bez SSE).
- Integracja z Emby sprawdzona tylko na symulowanym serwerze.
- Język osadzonych napisów jest brany z metadanych pliku (bez analizy treści); napisy bez kodu języka mają status „Niepewne”.
- Obraz Docker z gałęzi `v2` nie był testowany na prawdziwym hoście (CI buduje obraz, testy działają na Node 24).

## Rozwój

Wymagany Node.js 24. Bez zależności npm.

```sh
npm test
APP_SECRET=$(openssl rand -hex 32) ADMIN_PASSWORD=haslo-testowe-123 DATA_DIR=./data npm start
```

Struktura: `src/server/` (API, baza, kolejka, dostawcy, parser), `src/web/` (interfejs bez kroku budowania), `test/`.

## Obraz Docker i wydania

GitHub Actions (`.github/workflows/docker.yml`) uruchamia testy i buduje obraz `ghcr.io/gadziunet/subflow`: push do `main` daje tag `edge`, push do `v2` tag `v2`, tag `x.y.z` (lub `vx.y.z`) tag `x.y.z` i wydanie na GitHubie z opisem z `CHANGELOG.md`. Przed wydaniem podbij wersję w `package.json` — Actions sprawdzi zgodność z tagiem.

## Dostawcy — dokumentacja

- Scaleway Generative APIs: https://www.scaleway.com/en/docs/generative-apis/
- OpenAI: https://platform.openai.com/docs/
- Gemini: https://ai.google.dev/gemini-api/docs
- DeepL: https://developers.deepl.com/
- Google Cloud Translation: https://cloud.google.com/translate/docs
- LibreTranslate: https://docs.libretranslate.com/

Koszt tłumaczenia rozlicza dostawca. Dialogi są wysyłane do wybranego dostawcy — tłumacz tylko materiały, do których masz prawa.
