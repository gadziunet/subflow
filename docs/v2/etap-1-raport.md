# SubFlow 2.0 — Etap 1: raport

Stan na 28.11.2026, gałąź `v2`, wersja `2.0.0-alpha.1`.

## Zakres zrealizowany

| Punkt planu (Etap 0, sekcja 9) | Stan |
|---|---|
| Rozbicie kodu na czytelne moduły | Zrobione: `src/server/` (11 modułów), `src/web/` (widoki, słowniki, style) |
| Node 24 LTS w Dockerfile i CI | Zrobione |
| `schema_migrations`, kopia, migracja v1, test migracji i rollbacku | Zrobione |
| Jeden właściciel, bez rejestracji, admina i trybu public | Zrobione |
| Ustawienia w bazie, dostawcy w panelu, maskowany klucz, test połączenia | Zrobione |
| Nowy interfejs: nawigacja, Tłumaczenie plików, Historia, Ustawienia, PL/EN | Zrobione |

Dodatkowo: typ dostawcy „OpenAI-compatible” (dowolny adres, np. Ollama), token CSRF, zmiana hasła z wylogowaniem innych sesji, `TRUSTED_PROXY`, lista zmian w aplikacji, motyw systemowy.

## Moduły serwera

| Plik | Odpowiada za |
|---|---|
| `config.mjs` | Zmienne środowiskowe i ich walidacja |
| `db.mjs`, `migrations.mjs` | Otwarcie bazy, kopia `VACUUM INTO`, migracje w transakcji |
| `crypto.mjs` | AES-256-GCM dla kluczy, scrypt dla haseł |
| `auth.mjs` | Właściciel, sesje, CSRF, limit prób, zaufane proxy |
| `settings.mjs` | Ustawienia w bazie z walidacją |
| `connections.mjs` | Dostawcy: zapis, maskowanie, import z env (jednorazowy) |
| `providers.mjs` | Adaptery tłumaczeń i test połączenia, klasy błędów |
| `queue.mjs` | Zadania, worker, limit dzienny, sprzątanie |
| `archive.mjs` | Konta z 1.x: przeniesienie lub usunięcie |
| `routes.mjs`, `http.mjs`, `index.mjs` | API, pliki statyczne, start |

## API

Wszystkie trasy poza `GET /api/health`, `GET /api/session` i `POST /api/auth/login` wymagają zalogowania. Każde żądanie zmieniające dane wymaga nagłówka `X-CSRF-Token`.

| Metoda i ścieżka | Opis |
|---|---|
| `GET /api/health` | Stan aplikacji |
| `GET /api/session` | Wersja, zalogowany użytkownik, token CSRF, ustawienia ogólne |
| `POST /api/auth/login` · `logout` · `password` | Logowanie, wylogowanie, zmiana hasła |
| `GET`, `PATCH /api/settings` | Ustawienia `general` i `limits` |
| `GET`, `POST /api/providers` | Lista typów i dostawców (bez kluczy), dodanie |
| `PATCH`, `DELETE /api/providers/:id` | Zmiana (klucz tylko gdy podany), usunięcie |
| `POST /api/providers/:id/test` | Test bez tłumaczenia: lista modeli, czas odpowiedzi, kod błędu |
| `GET`, `POST /api/jobs` | Lista, nowe zadanie (`connectionId`, `source`, `target`, `suffix`, `files`) |
| `GET`, `DELETE /api/jobs/:id` · `POST …/cancel` · `…/retry` | Zadanie |
| `GET`, `PUT /api/jobs/:id/files/:fileId` | Wynik pliku, zapis edycji |
| `GET /api/usage` | Znaki dzisiaj, w kolejce, limit |
| `GET /api/archive` · `POST …/:id/import` · `DELETE …/:id` | Dane kont z 1.x |
| `GET /api/changelog` | Lista zmian |

Kody błędów testu połączenia: `auth` (401/403), `not_found` (404), `rate_limit` (429), `server` (5xx), `request`, `network`, `timeout`, `invalid`. Pełna dokumentacja OpenAPI jest planowana na Etap 5.

## Testy

Komenda: `npm test` na Node 24.22.3.

| Plik | Testy | Wynik |
|---|---|---|
| `test/integration.test.mjs` | 2 | przechodzą — logowanie, CSRF, ustawienia, dostawcy (bez wycieku klucza), test połączenia OK i 404, zadanie przez symulowany Scaleway, edycja, limit dzienny, traversal w plikach statycznych, zmiana hasła, restart bez ponownego importu z env, klucz nie trafia do logów, brak `ADMIN_PASSWORD` przy pierwszym starcie |
| `test/migration.test.mjs` | 4 | przechodzą — migracja 1.x, rollback z kopii, wycofanie nieudanej migracji, nowa instalacja |
| `test/i18n.test.mjs` | 2 | przechodzą — te same klucze PL/EN, każdy użyty klucz istnieje |
| `test/subtitles.test.mjs`, `test/v1-baseline.test.mjs` | 20 | 14 przechodzi, 6 TODO (błędy i ograniczenia parsera z Etapu 0) |

Razem 28 testów: 22 przechodzi, 0 błędów, 6 TODO.

### Test aktualizacji na prawdziwych danych 1.0.7

1. Uruchomiona wersja 1.0.7 (kod z `main`): konto admina, rejestracja konta `bob`, po jednym ukończonym zadaniu na konto.
2. Na tych samych danych uruchomiona 2.0 na Node 24, bez `ADMIN_PASSWORD`: kopia `subflow-v1-….sqlite`, migracje 1 i 2, import dwóch dostawców z env.
3. Ponowienie zadania z 1.x po migracji (klucz zapisany starym sposobem) — przetłumaczone poprawnie.

### Test w przeglądarce (Chrome, na zmigrowanych danych)

Logowanie złym i dobrym hasłem; historia z zadaniem z 1.x (zadanie `bob` ukryte); 12 plików → symulowany Scaleway → sufiks `.PL` → ZIP z 12 plikami w UTF-8 z BOM; edycja i zapis; test połączenia (klucz nieobecny w HTML strony, tylko `••••` i 4 ostatnie znaki); przeniesienie danych `bob`; lista zmian; przełączenie na EN i ciemny motyw; widok mobilny 390 px bez poziomego przewijania; wylogowanie. Konsola przeglądarki bez błędów (poza celowym 401 przy złym haśle).

## Nie przetestowano

- Budowanie i uruchomienie obrazu Docker (brak demona Dockera w środowisku; obraz zbuduje CI).
- Prawdziwe API dostawców — tylko symulowane serwery, zgodnie ze specyfikacją.
- Safari i Firefox; testy tylko w Chrome.

## Znane ograniczenia (do kolejnych etapów)

- Parser: 2 błędy i 4 ograniczenia z Etapu 0 (testy TODO) — Etap 2.
- Brak checkpointu partii: po restarcie plik tłumaczony od początku — Etap 2.
- Zużycie liczone w znakach, bez tokenów i kosztów — Etap 2.
- Odpytywanie co 2 s zamiast SSE — Etap 2.
- Logowanie nie może być wyłączone (specyfikacja dopuszcza to dla prywatnej instalacji) — decyzja odłożona.
- Brak ochrony SSRF dla adresów dostawców: adres może ustawić tylko zalogowany właściciel, przekierowania są blokowane, ale adresy prywatne są dozwolone (potrzebne dla Ollama i LibreTranslate w sieci lokalnej). Pełna lista dozwolonych adresów — Etap 5.
