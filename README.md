# SubFlow

Node.js 22, SQLite, kolejka serwerowa (jeden proces i jeden worker), konta, historia, edycja, eksport ZIP, panel administratora. Nie wymaga instalowania paczek npm.

## Instalacja Docker Compose

```sh
cp .env.example .env
openssl rand -hex 32
nano .env
# Wstaw losowy wynik jako APP_SECRET i ustaw ADMIN_PASSWORD (min. 12 znaków).
docker compose up -d --build
docker compose logs -f
```

Domyślnie http://127.0.0.1:8080. LAN: BIND_ADDRESS=0.0.0.0, ogranicz dostęp firewallem. Przy dostępie niezaufanym obowiązkowo HTTPS. Portainer: stack z repozytorium Git zawierającym całe źródło i plik .env na serwerze (lub dostosuj env_file); samo wklejenie YAML nie zapewnia kontekstu budowania. Nie uruchamiaj więcej niż jednej repliki. Dane w wolumenie subflow-data; backup wykonuj po zatrzymaniu usługi, zachowaj APP_SECRET osobno. Zmiana ADMIN_PASSWORD po pierwszym uruchomieniu nie zmienia istniejącego hasła. Brak migracji z 0.1 (nie miała bazy).

## Publiczny serwis

APP_MODE=public, SECURE_COOKIE=true, ALLOW_REGISTRATION=true (opcjonalnie), BIND_ADDRESS=127.0.0.1. Reverse proxy HTTPS musi znajdować się na tym samym hoście lub na odpowiednio skonfigurowanej prywatnej sieci. Użytkownicy wprowadzają własne klucze; klucze serwerowe są niedostępne w tym trybie. Limit dzienny znaków na konto, limit logowania według IP połączenia (za proxy wspólny), izolacja danych, scrypt, sesje HttpOnly/SameSite, szyfrowanie kluczy AES-GCM. Przed otwartą rejestracją potrzebne są CAPTCHA, limity globalne i dyskowe, weryfikacja adresu e-mail, odzyskiwanie haseł, monitoring i audyt. Nie jest to gotowy do nieograniczonej publicznej eksploatacji produkt.

## Dostawcy

W trybie self-hosted strona nie ma pola klucza API. Lista silników pokazuje tylko dostawców z kluczem w env (LibreTranslate: ustawiony LIBRETRANSLATE_URL) razem z modelem. Aktywne silniki są też wypisywane w logu przy starcie. W trybie public użytkownicy wpisują własne klucze.

Google: włącz Cloud Translation API i billing, utwórz ograniczony klucz. https://cloud.google.com/translate/docs/basic/translating-text
DeepL: klucz API Free lub Pro, DEEPL_FREE=false dla Pro. https://developers.deepl.com/
OpenAI: klucz API oraz OPENAI_MODEL. https://platform.openai.com/docs/
Gemini: klucz API oraz GEMINI_MODEL. https://ai.google.dev/gemini-api/docs
Scaleway AI: klucz API (Secret Key) oraz SCALEWAY_MODEL; SCALEWAY_BASE_URL domyślnie https://api.scaleway.ai/v1 (API zgodne z OpenAI). https://www.scaleway.com/en/docs/generative-apis/
LibreTranslate: tylko self-hosted, ustaw LIBRETRANSLATE_URL na zaufaną usługę dostępną z kontenera, opcjonalnie klucz. Silnik nie jest instalowany automatycznie. https://docs.libretranslate.com/
Modele i kombinacje języków mogą wymagać dostosowania. Nie sprawdzono prawdziwych usług. Koszt rozlicza dostawca; limit znaków jest limitem aplikacji, nie gwarancją limitu kosztów. AI może popełnić błędy. Dialogi wysyłane do dostawcy. Nie przesyłaj danych, których nie masz prawa przetwarzać.

## Funkcje i ograniczenia

Do 50 plików po 500 KB. Wejście: UTF-8, UTF-16 (z BOM) albo wybrane kodowanie dla starszych plików (np. Windows-1250). Wynik zawsze w UTF-8 z BOM, żeby odtwarzacze i telewizory poprawnie pokazywały polskie znaki. sufiks przed rozszerzeniem, SRT/ASS/SSA/VTT. Kolejka trwała, automatyczny postęp, anulowanie pomiędzy partiami, ponawianie błędnych plików od początku (możliwe ponowne naliczenie kosztu), historia, pobieranie ZIP i edycja. Restart wznawia pliki od początku, nie od ostatniej partii. Jeden worker. Klucze zaszyfrowane w bazie, treść napisów nie jest szyfrowana na dysku. Retencja dotyczy zakończonych zadań, sprzątanie co minutę; usunięcie rekordu nie gwarantuje bezpiecznego wymazania kopii SQLite i backupów. Edycja sprawdza czy parser znajduje dialog, nie gwarantuje zachowania wszystkich czasów. Brak pełnego kontekstu między odcinkami, słowników, deduplikacji, resetowania haseł. Nie testowano przeglądarki ani Dockera. 

## Cloudron

Pliki pakietu: `CloudronManifest.json`, `Dockerfile.cloudron`, `cloudron/start.sh`, `cloudron/env.template`.

Obraz buduje GitHub Actions (`.github/workflows/docker.yml`): push do `main` daje tag `edge`, tag `1.0.0` lub `v1.0.0` daje tag `1.0.0` w `ghcr.io/gadziunet/subflow`.

Instalacja ręczna z CLI:

```sh
cloudron install --image ghcr.io/gadziunet/subflow:edge --location subflow.example.com
```

Nowe wydanie: podbij wersję w `package.json` i `CloudronManifest.json`, dopisz sekcję `[x.y.z]` na górze `CHANGELOG`, zrób commit, potem `git tag x.y.z && git push --tags` (tag może być też z literą v, np. `v1.0.2`). Actions sprawdzi, czy tag zgadza się z wersją, zbuduje obraz `x.y.z` i utworzy wydanie na GitHubie z opisem z `CHANGELOG`.

Albo lokalny build: `cloudron build`, potem `cloudron install`.

Przy pierwszym starcie `start.sh` tworzy `/app/data/env` z losowym `APP_SECRET` i hasłem admina. Hasło: Terminal aplikacji, `grep ADMIN_PASSWORD /app/data/env`. Klucze API wpisujesz w tym pliku i restartujesz aplikację. Zmienne ustawione przez `cloudron env set` mają pierwszeństwo przed plikiem. `SECURE_COOKIE=true` jest ustawiane zawsze (Cloudron daje HTTPS). Dane i baza SQLite są w `/app/data` i trafiają do backupu Cloudron.

Za proxy Cloudron wszyscy klienci mają ten sam adres IP, więc limit logowania (20 prób na minutę) jest wspólny dla wszystkich.

## Testy

`npm test` na Node.js 22 — 4 testy parsera i nazewnictwa, 1 test integracyjny (logowanie, rejestracja, izolacja, tłumaczenie przez symulowane LibreTranslate, edycja, trwałość po restarcie i blokowanie konta). SQLite w Node 22 może generować ostrzeżenie o eksperymentalnym module. Lokalnie: ustaw zmienne środowiskowe i `npm start`.
