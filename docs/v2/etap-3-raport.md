# SubFlow 2.0 — Etap 3: raport

Stan na 28.11.2026, gałąź `v2`, wersja `2.0.0-alpha.3`.

## Zakres

| Wymaganie (specyfikacja, sekcje 4–5) | Stan |
|---|---|
| Foldery tylko z jawnej listy (`MEDIA_ROOTS` + bind mount), wybór wielu folderów i filmów, podfoldery opcjonalnie | Zrobione |
| Ręczne skanowanie, bez watchera i harmonogramu, oddzielone od płatnych zapytań | Zrobione |
| FFprobe: kodek, język, tytuł, forced / default / hearing_impaired; MKV i MP4 | Zrobione |
| Napisy obrazkowe (PGS, VobSub, DVB) oznaczone jako wymagające OCR | Zrobione |
| Ekstrakcja ścieżek tekstowych bez remuksowania (ffmpeg, tablica argumentów, bez powłoki, limity czasu i pamięci) | Zrobione |
| Napisy obok pliku: dokładna podstawa nazwy, `.en .eng .english .pl .pol .polish [PL]`, forced/SDH/HI, wielkość liter | Zrobione |
| Kodowania: UTF-8, UTF-16 z BOM, Windows-1250/1252 zgadywane i oznaczane | Zrobione |
| Rozpoznawanie języka lokalnie z treści, sprzeczność lub za krótka próbka → niepewne | Zrobione dla napisów obok pliku; osadzone — z metadanych |
| Statusy i agregacja folderów, filtry, domyślny wybór „Brak PL” ze źródłem | Zrobione |
| Wybór źródła (preferencja: pełne EN tekstowe, bez SDH, przy kilku — wybór) | Zrobione |
| Dry run: znaki, szacunek tokenów i kosztu, konflikty i pominięcia | Zrobione |
| Bezpieczny zapis: plik tymczasowy, publikacja bez nadpisywania, brak praw → pobranie wyniku, ponowna weryfikacja odcinka | Zrobione |
| Ochrona ścieżek: traversal, ścieżki absolutne, symlinki poza folder, cały system plików jako folder | Zrobione |
| Nazewnictwo: zamiana `.en` → `.pl`, blokada pustego sufiksu, nazwa wyniku od nazwy filmu | Zrobione |

Poza zakresem tego etapu: konwersja SRT↔ASS↔VTT, tryb dwujęzyczny, szablony nazw (`{name}.{lang}`), limity budżetu w walucie, Emby.

## Statusy

| Status | Kiedy |
|---|---|
| Ma PL (`HAS_TARGET`) | pełne napisy PL (także SDH i obrazkowe), pewny język |
| Niepewne (`UNKNOWN`) | ścieżka bez kodu języka, sprzeczne kody w nazwie, nazwa `.pl` przy tekście rozpoznanym jako EN (i odwrotnie) — sprawdzane przed „forced” i „brak PL”, żeby nie tłumaczyć filmu, który może już mieć PL |
| Tylko PL forced (`TARGET_FORCED_ONLY`) | tylko napisy PL forced; można tłumaczyć po ręcznym zaznaczeniu |
| Brak PL (`MISSING_TARGET`) | jest pełne tekstowe źródło EN |
| Błąd odczytu (`INVALID`) | uszkodzone napisy albo ffprobe nie odczytał pliku |
| Brak źródła EN (`NO_SOURCE`) | brak napisów albo tylko inne języki / obrazkowe EN / forced EN |
| W tłumaczeniu | odcinek ma plik w kolejce (osobny stan, liczony na bieżąco) |

## Bezpieczeństwo plików

- Folder z `MEDIA_ROOTS` musi istnieć i nie może być `/`. Każda ścieżka od przeglądarki jest względna i sprawdzana: bez `..`, `\`, znaku NUL, ścieżek absolutnych.
- Przed każdym odczytem i zapisem ścieżka jest rozwiązywana (`realpath`) i musi leżeć w folderze. Symlinki prowadzące poza folder są ukryte w liście i odrzucane.
- Odczyt napisów z `O_NOFOLLOW` i limitem 2 MB. Zapis: plik tymczasowy w tym samym folderze (`O_EXCL | O_NOFOLLOW`), `fsync`, potem `link()` — kończy się błędem, jeśli plik docelowy już istnieje, więc nie ma nadpisania nawet w wyścigu. Na systemach plików bez twardych linków: `copyFile` z `COPYFILE_EXCL`. Plik tymczasowy jest zawsze usuwany.
- Pliki wideo i napisy źródłowe są tylko czytane. Test sprawdza sumy SHA-256 przed i po.
- Kontener nadal działa jako `node`, bez dostępu do gniazda Dockera; ffmpeg i ffprobe uruchamiane bez powłoki, z limitem czasu.

## Migracja bazy 3 → 4

Automatyczna kopia `subflow-schema3-….sqlite`, potem w jednej transakcji: `scan_runs`, `media_items`, `subtitle_tracks`, `media_plans`, kolumny zapisu w `job_files`, indeksy.

## Nowe API

| Metoda i ścieżka | Opis |
|---|---|
| `GET /api/media/roots` | Udostępnione foldery z podsumowaniem |
| `GET /api/media/browse?root=&path=` | Podfoldery (z podsumowaniem) i filmy (ze statusem, zmiana od skanu) |
| `GET /api/media/items?root=&path=&recursive=1&filter=` | Przeskanowane odcinki ze ścieżkami napisów, filtry: `all missing has forced unknown nosource` |
| `POST /api/media/scans` · `GET /api/media/scans/:id` | Ręczny skan `{root, paths, recursive}`, postęp i ostrzeżenia; jeden skan naraz |
| `POST /api/media/plans` | Dry run `{connectionId, target, suffix, items:[{itemId, trackId}]}` → pliki, znaki, szacunek, pominięcia (bez zapytań do dostawcy) |
| `POST /api/media/plans/:id/confirm` | Ponowne sprawdzenie konfliktów i utworzenie zadania; podsumowanie ważne 1 h |

Plik zadania z folderu ma w `GET /api/jobs/:id`: `targetRel`, `writeState` (`written`, `conflict`, `error`) i `writeError`.

## Testy

Komenda: `npm test` na Node 24.22.3 z ffmpeg 6.1. **59 testów: 59 przechodzi, 0 błędów, 0 TODO.** Wszystkie TODO z Etapu 0 są zamknięte.

| Plik | Co sprawdza |
|---|---|
| `media.test.mjs` (7) | rozpoznawanie języka, sufiksy, dopasowanie napisów do filmu, wszystkie statusy z bitmapami PGS (symulowany wynik ffprobe), Windows-1250, sprzeczność nazwy i treści, traversal i symlinki, zapis bez nadpisywania |
| `media-integration.test.mjs` (1) | prawdziwe pliki MKV i MP4 z osadzonymi napisami (generowane ffmpeg): dwa foldery → skan (12 filmów, symlink spoza folderu pominięty) → 12 oczekiwanych statusów → filtr „Brak PL” → dry run bez zapytań do dostawcy → plik docelowy pojawiający się po dry run pominięty → wyścig przy zapisie (cudzy plik nietknięty) → zapis obok filmu z BOM → status „Ma PL” → niezmienione sumy SHA-256 wideo i napisów źródłowych → brak plików tymczasowych |
| `v1-baseline.test.mjs` | odblokowane testy nazw + przykłady ze specyfikacji |
| pozostałe | bez zmian, migracje porównują z najnowszą wersją |

CI instaluje ffmpeg przed testami. Bez ffmpeg test integracyjny folderów jest pomijany (zgłaszany jako `skipped`).

### Przeglądarka (Chrome, desktop i 390 px)

Zaznaczenie folderu w podfolderze i drugiego na górze (zaznaczenie zostaje przy nawigacji), skan, filtry z liczbami, domyślny wybór, dry run, potwierdzenie, historia z informacją o zapisie, podsumowanie folderu po zapisie (100%), widok mobilny jako karty. Konsola bez błędów.

Test w przeglądarce wykrył i pozwolił naprawić trzy błędy: utrata zaznaczenia przy przechodzeniu między folderami, napis „null” w widokach (dotyczył też starszych widoków), nieaktualny wybór źródła po ponownym skanie.

## Ograniczenia

- Język napisów osadzonych pochodzi z metadanych pliku. Bez kodu języka ścieżka ma status „Niepewne”; analiza treści osadzonych ścieżek (wymaga wyciągnięcia ich przy skanie) jest do rozważenia.
- Rozpoznawanie języka z treści rozróżnia PL i EN; inne języki są rozpoznawane tylko z nazwy pliku lub metadanych.
- Brak praw zapisu na prawdziwym udziale (SMB/NFS) i zachowanie `link()` na tych systemach plików nie były testowane — tylko lokalny system plików. Ścieżka zapasowa `copyFile` z `COPYFILE_EXCL` jest w kodzie.
- Obraz Docker z ffmpeg zbuduje CI; nie był uruchamiany na prawdziwym hoście.
