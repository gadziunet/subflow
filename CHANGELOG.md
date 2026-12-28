# Changelog

## [2.0.0]
- Wersja stabilna 2.0 (koniec bety)
- Foldery prowadzą krok po kroku: wybór folderów → skanowanie → odcinki → ustawienia → podsumowanie z kosztem → dodano do kolejki. Na każdym etapie widać tylko jego zawartość, przycisk Wstecz i pasek etapów
- Wybór folderów: kliknięcie folderu go otwiera; filtry (Bez PL, Z PL, Tylko forced, Niepewne, Brak źródła) pokazują tylko pasujące filmy, a „Zaznacz wszystko” zaznacza widoczne; przyciski „Zaznacz wszystko” i „Wyczyść zaznaczenie” są po lewej nad listą i pod nią; „Dalej” działa dopiero po zaznaczeniu
- Odcinki: filtr według podfolderu (np. „2025”, „2026”) z liczbą odcinków z PL; działa razem z filtrami statusów, a licznik pokazuje, ile zaznaczonych jest w oglądanym podfolderze
- Tłumaczenie plików prowadzi krok po kroku: pliki → ustawienia → podsumowanie i start; nazwy plików wynikowych poprawia się na ostatnim etapie
- Podgląd nazw nie zgłasza już fałszywego konfliktu, gdy odcinki o tej samej nazwie są w różnych folderach
- Obraz Docker: stabilny tag `x.y.z` dostaje też tag `latest`; docker-compose.yml i szablon Unraid używają `latest` zamiast `edge`

## [2.0.0-beta.2]
- Foldery: przycisk „Zaznacz wszystko”, a okno „Odcinki” pokazuje tylko zaznaczone pozycje; zaznaczenie zostaje po skanowaniu
- Usunięta zakładka Ustawienia → „Dane z 1.x” i jej API; dane innych kont z 1.x zostają w bazie
- Porządki w kodzie: usunięte nieużywane funkcje, teksty i style
- Naprawa błędu „Tłumaczenie zmieniło znaczniki formatowania”: każdy przetłumaczony dialog jest od razu sprawdzany, czy po złożeniu pliku da te same znaczniki (kolejność, początek i koniec linii, przypadkowe `<...>`, `{...}`, `\N`, pusta linia). Błędny dialog jest tłumaczony ponownie, a nie psuje całego pliku
- Ponowienie zadania, które wcześniej padło na tym błędzie, tłumaczy ponownie tylko błędne dialogi; poprawne zapisane partie zostają
- Status odcinka jest odświeżany przed oznaczeniem pliku jako zapisanego
- Folder z filmami podpięty pod `/media` działa bez `MEDIA_ROOTS` (widoczny jako „Multimedia”)
- Szablon Unraid (`unraid/subflow.xml`) z ikoną; przy starcie jako root kontener sam nadaje `/data` właściciela PUID:PGID i uruchamia aplikację bez roota

## [2.0.0-beta.1]
- Nowe widoki: Przegląd (zadania, zużycie, budżet, stan folderów, diagnostyka) i Kolejka (zadania w toku); Historia pokazuje zakończone
- Postęp na żywo przez Server-Sent Events, przy braku połączenia odświeżanie co 2 s
- Nazwy wyników: szablony {name}, {lang}, {source}, {engine}, podgląd liczony przez serwer, własna nazwa dla każdego pliku, blokada duplikatów bez względu na wielkość liter i nazw zastrzeżonych
- Konwersja SRT, ASS i VTT na życzenie (z ostrzeżeniem o utracie stylów ASS) oraz napisy dwujęzyczne; także przy zapisie obok filmu i w profilach
- Limity kosztów w walucie: na zadanie, dzień i miesiąc; rezerwacja maksymalnego kosztu przed każdym zapytaniem, wstrzymanie zadania z podanym powodem, tryb ścisły dla modeli bez ceny; koszt szacowany, gdy dostawca nie podaje zużycia
- Ochrona SSRF: połączenia do dostawców i Emby tylko przez https, adresy prywatne blokowane także po DNS, bez przekierowań; lokalne usługi przez ALLOW_PRIVATE_HOSTS
- Kopia zapasowa w panelu: kopia bazy do pobrania, eksport i import konfiguracji (klucze opcjonalnie, szyfrowane hasłem), import walidowany i w jednej transakcji
- Słowniki: import i eksport CSV (przecinek lub średnik, UTF-8 lub Windows-1250, nagłówki polskie lub angielskie)
- Docker: obraz wieloetapowy z etapem testów, tini, PUID/PGID, obrazy AMD64 i ARM64, test Docker Compose w CI, archiwum ZIP w wydaniu
- Dokumentacja: instalacja (Linux, Portainer, Synology, Unraid, reverse proxy), SECURITY.md, OpenAPI, licencja MIT
- Migracja bazy 5 -> 6 z automatyczną kopią

## [2.0.0-alpha.4]
- Edytor: dialogi w tabeli z czasami tylko do odczytu, wyszukiwanie i zamiana, zapis wersji (ostatnie 20) i przywracanie, walidacja przed zapisem (czasy, liczba dialogów, puste dialogi, ostrzeżenia o znacznikach)
- Słowniki dla seriali i projektów: postacie z płcią, preferowane formy, terminy; model AI dostaje tylko pasujące hasła
- Profile tłumaczeń: dostawca, model, języki, sufiks, słownik, prompt i ustawienia silnika; propozycje Ekonomiczny / Standard / Wysoka jakość; kopia profilu w zadaniu
- Pamięć tłumaczeń (opcjonalna): ponowne użycie dialogów przy tym samym kontekście, modelu, promptie i słowniku
- Integracja z Emby (opcjonalna): klucz szyfrowany, test połączenia, odświeżenie zmienionych plików z mapowaniem ścieżek albo całej biblioteki, ręcznie lub po zapisie
- Migracja bazy 4 -> 5 z automatyczną kopią

## [2.0.0-alpha.3]
- Nowy widok Foldery: przeglądanie udostępnionych folderów (MEDIA_ROOTS), zaznaczanie wielu folderów i filmów, ręczne skanowanie z podfolderami lub bez
- Wykrywanie napisów osadzonych (ffprobe: MKV, MP4) i zewnętrznych (.en, .eng, .english, .pl, .pol, .polish, [PL], forced, SDH), lokalne rozpoznawanie języka z treści, zgadywanie Windows-1250
- Statusy odcinków (Ma PL, Tylko PL forced, Brak PL, Brak źródła, Niepewne, Błąd odczytu, W tłumaczeniu), podsumowanie folderów, filtry, wybór ścieżki źródłowej
- Dry run przed tłumaczeniem: wyciągnięcie napisów, liczba znaków, szacunek tokenów i kosztu, konflikty i pominięcia
- Bezpieczny zapis obok filmu: plik tymczasowy i publikacja bez nadpisywania, ponowna weryfikacja statusu odcinka; przy konflikcie lub braku praw wynik do pobrania
- Ochrona ścieżek: odrzucanie traversal, ścieżek absolutnych i symlinków poza udostępniony folder
- Nazwy: zamiana istniejącego kodu języka (EP01.en.srt -> EP01.pl.srt), blokada pustego sufiksu
- ffmpeg w obrazie Docker, migracja bazy 3 -> 4 z automatyczną kopią

## [2.0.0-alpha.2]
- Parser: dialog w kilku liniach tłumaczony jako całość, tagi zamieniane na znaczniki i odtwarzane bez zmian, naprawione SRT bez pustej linii i rysunki ASS
- Odpowiedź modelu z ID dialogów (JSON schema dla Scaleway i OpenAI), kontekst poprzednich dialogów
- Ponawianie tylko błędnych dialogów, czekanie po 429/5xx (z Retry-After), dzielenie partii przy uciętej odpowiedzi, tłumaczenie fragmentów jako ostatnia deska ratunku
- Zapis postępu po każdej partii: po restarcie lub pauzie tłumaczenie wraca od miejsca przerwania
- Pauza i wznawianie zadań, kilka plików równolegle
- Parametry modelu w panelu (temperatura, top_p, limit tokenów, timeout, reasoning i inne) wysyłane tylko gdy ustawione, edytowalny prompt, dodatkowe parametry JSON z blokadą kluczowych pól
- Zakładka Silnik: wielkość partii, kontekst, równoległość, ponowienia
- Widok Wykorzystanie API: zapytania, znaki, tokeny i szacowany koszt dziś i w miesiącu, cennik per dostawca i model
- Płatny test tłumaczenia próbki z wynikiem i zużyciem
- Migracja bazy 2 -> 3 z automatyczną kopią

## [2.0.0-alpha.1]
- Jeden właściciel zamiast kont: usunięte rejestracja, panel administratora i tryb public
- Dostawcy i klucze API w panelu ustawień (szyfrowane, maskowane), test połączenia z listą modeli bez płatnego tłumaczenia
- Nowy typ dostawcy: dowolne API zgodne z OpenAI (np. Ollama)
- Ustawienia w panelu: język PL/EN, motyw jasny/ciemny/systemowy, domyślne języki, sufiks i kodowanie, limity
- Nowy interfejs: Tłumaczenie plików, Historia, Ustawienia; wersja i lista zmian w stopce
- Migracja bazy z 1.x z automatyczną kopią i możliwością powrotu; dane innych kont do ręcznego przeniesienia
- Ochrona CSRF, zmiana hasła, zaufane proxy dla limitu logowania
- Dzienny limit liczy faktycznie przetłumaczone znaki i kolejkę, a nie nieudane próby
- Node.js 24, dane w /data, wycofany pakiet Cloudron

## [1.0.7]
- Pobierane napisy zapisywane w UTF-8 z BOM (poprawne polskie znaki w odtwarzaczach i telewizorach)
- Wczytywanie plików UTF-16 oraz wybór kodowania dla starszych plików (np. Windows-1250)

## [1.0.6]
- Usunięte pole klucza API (tryb self-hosted): lista silników pokazuje tylko te z kluczem w env, razem z modelem
- Log przy starcie pokazuje aktywne silniki

## [1.0.5]
- Strona pokazuje aktualną wersję aplikacji
- Modele AI: przy złej liczbie linii w odpowiedzi porcja jest dzielona i tłumaczona ponownie
- Dokładniejsze polecenie dla modeli AI (wymagana liczba linii)

## [1.0.4]
- Nowy silnik: Scaleway AI (domyślny model qwen3.8-27b)

## [1.0.3]
- Pole klucza API jest ukryte, gdy wybrany silnik ma klucz ustawiony na serwerze

## [1.0.2]
- Domyślny model Gemini: gemini-3.5-flash-lite (gemini-2.5-flash został wyłączony przez Google)
- Błąd dostawcy pokazuje komunikat z API, nie tylko kod HTTP

## [1.0.1]
- Poprawka: dodawanie kilku plików naraz (wcześniej dodawał się tylko pierwszy)

## [1.0.0]
- Pierwsza wersja
