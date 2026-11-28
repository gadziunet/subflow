# SubFlow 2.0 — Etap 4: raport

Stan na 28.11.2026, gałąź `v2`, wersja `2.0.0-alpha.4`.

## Zakres

| Wymaganie (specyfikacja, sekcje 2, 6, 7) | Stan |
|---|---|
| Edytor: dwie kolumny, czasy tylko do odczytu, wyszukaj/zamień, zapis wersji, walidacja przed eksportem | Zrobione |
| Słownik per serial/projekt: imię, preferowana forma, płeć jeśli znana, terminy, uwagi | Zrobione |
| Własne profile: dostawca, model, języki, ustawienia AI i silnika, prompt, słownik, nazewnictwo; propozycje presetów; snapshot przy starcie | Zrobione |
| Pamięć tłumaczeń opcjonalna, klucz z językami, modelem, promptem, słownikiem, kontekstem i wersją parsera; tylko w tej instalacji | Zrobione |
| Historia, eksport pojedynczy i ZIP | Bez zmian od Etapu 1–2, działa |
| Opcjonalne Emby: ręczne odświeżenie lub po udanym zapisie, tylko jeśli włączone | Zrobione |
| PL/EN interfejsu | Zrobione w Etapie 1, rozszerzone o nowe widoki |

## Jak to działa

**Edytor** (`#/editor/zadanie/plik`, przycisk „Edytuj” w historii). Każdy wiersz to jeden dialog: numer, czas (tylko do odczytu), oryginał i tłumaczenie z tagami tak, jak są w pliku. Wyszukiwanie z liczbą wyników i filtrem „tylko pasujące”, zamiana we wszystkich dialogach. Zapis wysyła tylko zmienione dialogi. Serwer sprawdza: poprawny plik, ta sama liczba dialogów, te same czasy i metadane, brak pustych dialogów. Inne znaczniki niż w oryginale dają ostrzeżenie, nie błąd (np. celowe usunięcie kursywy). Przed każdym zapisem i przywróceniem powstaje wersja; trzymane jest 20 ostatnich. Gdy tłumaczenie ma inną liczbę dialogów niż oryginał, edytor przełącza się na edycję całego tekstu z tą samą walidacją.

**Słowniki** (zakładka Słowniki). Hasło: rodzaj (postać/termin), forma w oryginale, preferowana forma, płeć (tylko postacie: mężczyzna, kobieta, nijaka, niebinarna), uwagi. Do modelu trafiają tylko hasła występujące w tłumaczonej partii lub jej kontekście — mniej tokenów. Stała instrukcja techniczna mówi modelowi, żeby nie zgadywał płci postaci spoza słownika. DeepL, Google i LibreTranslate słownika nie dostają (ich API mają osobne, niekompatybilne słowniki).

**Profile** (Ustawienia → Profile). Wybór profilu przy tłumaczeniu plików i w Folderach ustawia dostawcę, model, języki, sufiks i słownik. Puste pola modelu, promptu i ustawień silnika = wartości z dostawcy i z zakładki Silnik. Propozycje Ekonomiczny / Standard / Wysoka jakość ustawiają wielkość partii, kontekst, ponowienia i temperaturę — opisane w interfejsie jako punkt wyjścia, nie ranking. Zadanie zapisuje kopię profilu i słownika; późniejsze zmiany nie wpływają na trwające zadania (sprawdzone testem).

**Pamięć tłumaczeń** (Ustawienia → Silnik, domyślnie wyłączona). Klucz: wersja parsera, języki, dostawca, model, prompt, parametry, cały słownik, poprzednie dialogi (kontekst) i tekst dialogu. Trafienie omija zapytanie do dostawcy. Statystyki i czyszczenie w ustawieniach.

**Emby** (Ustawienia → Emby, domyślnie wyłączone). Klucz API szyfrowany jak klucze dostawców, nigdy nie wraca do przeglądarki. Test: `GET /System/Info`. Odświeżenie: przy mapowaniu ścieżek `POST /Library/Media/Updated` z pełną ścieżką pliku widzianą przez Emby, bez mapowania `POST /Library/Refresh`. Automatycznie po zapisie napisów obok filmu (jeśli włączone) albo przyciskiem „Odśwież Emby” w Folderach. Nagłówek `X-Emby-Token`, przekierowania blokowane, limit czasu 15 s. Dostępne tylko dla zalogowanego właściciela.

Według zgłoszeń użytkowników Emby `Library/Media/Updated` na niektórych wersjach 4.8–4.9 odpowiada 204 bez efektu — wtedy warto przełączyć tryb na „cała biblioteka”.

## Migracja bazy 4 → 5

Kopia `subflow-schema4-….sqlite`, potem: `glossaries`, `glossary_entries`, `translation_profiles`, `translation_memory`, `file_versions`, indeksy. Ustawienia Emby i pamięci w istniejącej tabeli `settings`.

## Nowe API

| Metoda i ścieżka | Opis |
|---|---|
| `GET/POST /api/glossaries`, `GET/PATCH/DELETE /api/glossaries/:id` | Słowniki |
| `POST /api/glossaries/:id/entries`, `PATCH/DELETE …/entries/:entryId` | Hasła |
| `GET/POST /api/profiles`, `PATCH/DELETE /api/profiles/:id` | Profile; `GET` zwraca też propozycje |
| `POST /api/jobs` i `POST /api/media/plans` z `profileId`, `glossaryId` | Zadanie z profilem lub słownikiem |
| `GET/PUT /api/jobs/:id/files/:fileId/units` | Dialogi do edytora, zapis zmienionych `{changes:{c001:"…"}}` → `tagWarnings` |
| `GET …/versions`, `POST …/versions/:versionId/restore` | Wersje pliku |
| `GET/DELETE /api/memory` | Statystyki i czyszczenie pamięci |
| `GET/PATCH /api/emby`, `POST /api/emby/test`, `POST /api/emby/refresh` | Emby |

`PUT /api/jobs/:id/files/:fileId` (edycja całego tekstu) też tworzy wersję i przechodzi tę samą walidację.

## Testy

Komenda: `npm test` na Node 24.22.3 z ffmpeg. **63 testy: 63 przechodzi, 0 błędów, 0 pominiętych.**

| Plik | Co sprawdza |
|---|---|
| `tools.test.mjs` (3) | hasła słownika i walidacja, wybór tylko pasujących haseł; pamięć: drugi przebieg bez zapytań, brak trafień przy innym modelu i promptie, wyłączona pamięć; Emby: klucz zaszyfrowany i niewidoczny, test, odświeżenie ścieżki z mapowaniem i pełne bez mapowania, brak wywołań gdy automat wyłączony |
| `tools-integration.test.mjs` (1) | profil „Wysoka jakość” ze słownikiem przez API: model, temperatura, prompt i partie z profilu, do modelu tylko 2 z 3 haseł, płeć tylko dla postaci, snapshot słownika; edytor: czasy, zapis z ostrzeżeniem o usuniętym `<i>`, odrzucenie pustego dialogu i zmiany czasu, wersje i przywracanie; pamięć: drugi identyczny plik bez zapytań do dostawcy |
| pozostałe | bez zmian, wszystkie przechodzą |

### Przeglądarka (Chrome, desktop i 390 px)

Słownik z postacią i terminem, profil z propozycji „Wysoka jakość” ze słownikiem, włączenie pamięci, Emby z testem połączenia (symulowany serwer), tłumaczenie z profilem (dostawca ukryty, słownik i sufiks z profilu), edytor: wyszukiwanie (8 wyników), zamiana, zapis, wersja, przywrócenie, widok mobilny. Konsola bez błędów.

## Ograniczenia

- Emby sprawdzone tylko na symulowanym serwerze, nie na prawdziwym Emby.
- Słowniki nie działają z DeepL, Google i LibreTranslate.
- Pamięć tłumaczeń trafia tylko przy identycznym kontekście — przydaje się głównie przy ponownym tłumaczeniu tych samych plików, a nie przy powtarzających się kwestiach w różnych miejscach.
- Wyszukiwanie w edytorze jest tekstowe (bez wyrażeń regularnych) i działa na kolumnie tłumaczenia.
- Brak importu/eksportu słowników (np. CSV).

Etap 5 (wg specyfikacji): Docker wieloetapowy i dokumentacja instalacji (Portainer, Synology, Unraid, reverse proxy), testy E2E i bezpieczeństwa (SSRF, XSS, upload), backup/restore z panelu, SECURITY.md, OpenAPI, widoki Przegląd i Kolejka, przygotowanie bety i upublicznienia repozytorium.
