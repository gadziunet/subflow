# SubFlow 2.0 — Etap 2: raport

Stan na 28.11.2026, gałąź `v2`, wersja `2.0.0-alpha.2`.

## Zakres

| Wymaganie (specyfikacja, sekcje 6–8) | Stan |
|---|---|
| Parser bezstratny: dialog = jednostka z ID, placeholdery dla tagów, ochrona czasów i metadanych | Zrobione (`subtitles.mjs`, wersja parsera 2) |
| Naprawa 2 błędów i 2 ograniczeń parsera z Etapu 0 | Zrobione — testy TODO odblokowane |
| Odpowiedź JSON z ID, walidacja: duplikaty, obce ID, brakujące, puste, placeholdery, nowe tagi | Zrobione |
| Kontekst poprzednich dialogów (bez ponownego tłumaczenia) | Zrobione, domyślnie 10 |
| Retry tylko błędnych pozycji, backoff z jitter, Retry-After, dzielenie przy uciętej odpowiedzi | Zrobione |
| Checkpoint partii, wznowienie po restarcie i pauzie | Zrobione (`job_batches`) |
| Pauza / wznowienie / anulowanie, równoległość plików | Zrobione, domyślnie 3 pliki |
| Adaptery z deklaracją możliwości, parametry wysyłane tylko gdy ustawione, mapowanie `max_tokens` / `max_completion_tokens` | Zrobione |
| Edytowalny prompt + stała instrukcja techniczna, dodatkowe parametry JSON z blokadą pól | Zrobione |
| Structured output: `json_schema` (Scaleway, OpenAI), `json_object` (OpenAI-compatible), JSON MIME (Gemini) | Zrobione |
| Tokeny wejścia/wyjścia/rozumowania/cache, koszty z cennika, zapis każdej próby | Zrobione |
| Test połączenia bez kosztu + osobny jawny płatny test próbki | Zrobione |
| Dynamiczna lista modeli Scaleway (`GET /models`) z ręcznym ID jako zapasem | Zrobione (Etap 1, bez zmian) |

## Zgodność ze Scaleway

Sprawdzone w dokumentacji Scaleway (28.11.2026): obsługiwane `temperature`, `top_p`, `max_tokens`, `presence_penalty`, `response_format`, `seed`; nieobsługiwane m.in. `frequency_penalty`, `n`, `logit_bias`. Tryb `json_object` jest oznaczony jako przestarzały, więc używany jest `json_schema`. Zbyt wysoki limit tokenów odpowiedzi daje błąd 416, dlatego `max_tokens` jest domyślnie nieustawiony. Domyślna temperatura 0.2 (propozycja ze specyfikacji).

Nie sprawdzono na prawdziwym API Scaleway — wyłącznie na serwerze symulowanym, zgodnie ze specyfikacją (bez płatnych zapytań bez zgody).

## Jak działa tłumaczenie pliku

1. Parser dzieli plik na dialogi `c001`, `c002`… Tagi (`<i>`, `{\an8}`, `\N`, łamanie linii) w środku dialogu zamienia na `<x1/>`, `<x2/>`; tagi na początku i końcu oraz rysunki ASS nie są wysyłane wcale.
2. Dialogi są dzielone na partie (domyślnie do 80 dialogów i 6000 znaków). Plan partii jest zapisany przy pierwszym uruchomieniu.
3. Każda partia idzie z 10 poprzednimi dialogami i ich tłumaczeniem jako kontekstem.
4. Odpowiedź jest sprawdzana dialog po dialogu. Błędne dialogi są wysyłane ponownie (do 3 razy), przy uciętej odpowiedzi partia jest dzielona, a dialog z uparcie zgubionym znacznikiem jest tłumaczony w kawałkach między znacznikami.
5. Gotowa partia jest zapisywana w bazie. Po restarcie lub pauzie gotowe partie nie są wysyłane ponownie.
6. Po ostatniej partii plik jest składany i sprawdzany: ta sama liczba dialogów, te same czasy, metadane i znaczniki.

## Migracja bazy 2 → 3

Automatyczna kopia `subflow-schema2-….sqlite` w `/data/backup/`, potem w jednej transakcji: opcje dostawców (temperatura 0.2 dla Scaleway, OpenAI-compatible i Gemini), pauza zadań, plan i postęp plików, tabela `job_batches`, kolumny tokenów i kosztów w `usage_events`, tabela `model_prices`. Sprawdzone testem i na danych z wcześniejszego testu aktualizacji z 1.0.7.

## Nowe API

| Metoda i ścieżka | Opis |
|---|---|
| `POST /api/jobs/:id/pause`, `…/resume` | Pauza po bieżącej partii, wznowienie od zapisanego miejsca |
| `POST /api/providers/:id/sample` | Płatny test: `{text, source, target}` → wynik, czas, tokeny |
| `GET /api/usage` | `limits` (znaki dziś, w kolejce, limit), `day`, `month` (per dostawca i model: zapytania, nieudane, znaki, tokeny, koszt, liczba zapytań bez ceny) |
| `GET`, `POST /api/prices`, `DELETE /api/prices/:id` | Cennik: modele AI za 1 mln tokenów (wejście/wyjście), DeepL/Google/LibreTranslate za 1 mln znaków |
| `PATCH /api/settings` z `engine` | `batchSize`, `batchChars`, `context`, `concurrency`, `retries` |
| `PATCH /api/providers/:id` z `options` | Parametry modelu, `prompt`, `extra` |

Zadanie (`GET /api/jobs/:id`) zawiera `paused`, postęp `unitsDone`/`unitsTotal` per plik i `cost` (tokeny i koszt).

## Testy

Komenda: `npm test` na Node 24.22.3. **50 testów: 48 przechodzi, 0 błędów, 2 TODO** (nazewnictwo: pusty sufiks i zamiana `.en` → `.pl`, zaplanowane razem z trybem folderów).

| Plik | Testy | Co sprawdza |
|---|---|---|
| `engine.test.mjs` | 13 | partie, limit znaków, kontekst, brakujące/zduplikowane/obce ID, ucięta odpowiedź, 429 z Retry-After, 5xx, 401 bez ponawiania, timeout, niepoprawny JSON, placeholdery i tłumaczenie fragmentów, model zawsze błędny (bez pętli), checkpoint po awarii, pauza, ASS z rysunkami |
| `providers.test.mjs` | 8 | treść zapytań do Scaleway/OpenAI/Gemini/DeepL/Google, parametry tylko gdy ustawione, `max_completion_tokens`, odczyt tokenów, `<think>` i bloki kodu, kody 401/429/503/416, klucz nie trafia do błędów, lista modeli |
| `usage.test.mjs` | 1 | koszt zapisany w chwili zapytania i liczony wstecz z cennika, walidacja cennika |
| `integration.test.mjs` | 3 | m.in. pauza w środku pliku, restart serwera, wznowienie — każdy z 60 dialogów wysłany dokładnie raz; snapshot parametrów zadania po zmianie ustawień; tokeny i koszt; próbka |
| `migration.test.mjs` | 5 | dodana migracja 2 → 3 |
| pozostałe | 20 | parser, i18n |

### Przeglądarka (Chrome, dane po aktualizacji z 1.0.7)

Parametry modelu i prompt (zapis i odczyt po przeładowaniu), płatna próbka (tagi zachowane), zakładka Silnik, 4 pliki w tym jeden z 60 dialogami: pauza w połowie („Wstrzymane”, postęp stoi), wznowienie do końca, ZIP z poprawnie odtworzonymi tagami w wielowierszowych dialogach, widok Wykorzystanie API z kosztem po dodaniu ceny, EN i ciemny motyw. Konsola bez błędów.

## Ograniczenia i dalsze etapy

- Restart serwera w trakcie zapytania powtórzy tę jedną partię i jej koszt (specyfikacja: brak gwarancji exactly-once).
- Brak dry run z wyceną przed startem i limitów budżetu w walucie — Etap 3 (dry run) i dalej.
- Profile tłumaczeń i słowniki postaci — Etap 4. Na razie prompt i parametry są ustawiane per dostawca.
- Postęp przez odpytywanie co 2 s zamiast SSE.
- Parametry `seed` i `reasoning_effort` są wysyłane tylko, gdy je ustawisz — API nie ujawnia, które modele je obsługują.
- DeepL, Google i LibreTranslate nie zwracają tokenów; koszt liczony ze znaków według cennika.
