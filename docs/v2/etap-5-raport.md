# Etap 5 — raport (2.0.0-beta.1)

Zakres z `docs/v2/etap-5-plan.md`: punkty 1–9 wykonane w kodzie. Poniżej co jest, jak sprawdzone i czego brakuje.

## Co zostało zrobione

| Obszar | Pliki | Uwagi |
|---|---|---|
| Szablony nazw `{name}` `{lang}` `{source}` `{engine}`, własna nazwa pliku, walidacja (znaki sterujące, nazwy zastrzeżone, długość, duplikaty bez względu na wielkość liter) | `src/server/naming.mjs`, `queue.mjs`, `media/index.mjs`, `profiles.mjs`, `settings.mjs`, `/api/naming/preview` | Podgląd w przeglądarce liczy serwer, więc pokazuje dokładnie to, co powstanie. `{name}` bez kodu języka źródła (`EP01.en.srt` → `EP01`). |
| Konwersja SRT ↔ ASS ↔ VTT, napisy dwujęzyczne | `src/server/convert.mjs` | Wynik w bazie zostaje w formacie źródła (edytor działa bez zmian); konwersja i tryb dwujęzyczny przy pobraniu, ZIP i zapisie obok filmu. Z ASS zostają tekst, czasy, `\i` `\b` `\u`; style, pozycje i efekty giną — interfejs ostrzega. |
| Limity budżetu (zadanie, dzień, miesiąc), tryb ścisły | `src/server/budget.mjs`, `usage.mjs`, `queue.mjs` | Przed każdym zapytaniem rezerwowany jest maksymalny szacowany koszt (zaokrąglony w górę). Sprawdzenie i rezerwacja są synchroniczne w jednym procesie, więc równoległe pliki nie przekroczą limitu razem. Brak miejsca → zadanie wstrzymane z powodem (`job`, `day`, `month`, `unknown_price`, `currency`), zatwierdzone partie zostają. Gdy dostawca nie podaje zużycia, zapisywany jest koszt szacowany (oznaczony). |
| SSE | `src/server/events.mjs`, `GET /api/events`, `src/web/js/live.mjs` | Strumień mówi tylko „coś się zmieniło” (`jobs`, `scan`); stan pobierany z REST z sesją. Zdarzenia grupowane co 400 ms, heartbeat. Bez SSE odświeżanie co 2 s. |
| Ochrona SSRF | `src/server/net.mjs`, `providers.mjs`, `emby.mjs`, `connections.mjs` | Tylko https; prywatne, loopback, link-local, CGNAT, metadane i IPv6 ULA blokowane przy zapisie adresu i w chwili łączenia (własny `lookup`, więc także po zmianie DNS). Wyjątki tylko z `ALLOW_PRIVATE_HOSTS`. Przekierowania odrzucane, limit rozmiaru odpowiedzi. Uwaga: wychodzący proxy HTTP(S) nie jest obsługiwany. |
| Kopia zapasowa w panelu | `src/server/backup.mjs` | Kopia bazy online (`VACUUM INTO` + `integrity_check`), lista i pobieranie (tylko nazwy z listy). Eksport konfiguracji JSON; klucze opcjonalnie, szyfrowane hasłem (scrypt + AES-256-GCM), więc import działa przy innym `APP_SECRET`. Import: najpierw walidacja całego pliku i odszyfrowanie, potem jedna transakcja. Przywracanie samej bazy — procedura ręczna w README (zatrzymanie kontenera). |
| CSV słowników | `src/server/csv.mjs`, `glossaries.mjs` | RFC 4180, przecinek lub średnik, BOM, nagłówki EN/PL, Windows-1250 w przeglądarce. Błędny wiersz → odrzucenie całego pliku z numerem linii. Eksport chroni przed formułami arkusza (`=`, `+`, `-`, `@`). |
| Widoki Przegląd i Kolejka | `src/web/js/views/overview.mjs`, `queue.mjs`, `history.mjs` | Przegląd: liczby z bazy, budżet, foldery (z uwagą o nieaktualności skanu), diagnostyka (wersja, Node, schemat, FFmpeg, foldery, hosty lokalne, SSE). |
| Ustawienia: Budżet, Kopia zapasowa, nazewnictwo w Ogólnych i profilach, informacja o połączeniach wychodzących | `src/web/js/views/settings.mjs`, `src/web/js/naming.mjs` | |
| Docker | `Dockerfile`, `docker-compose.yml`, `.env.example`, `.github/workflows/docker.yml` | Etapy `base` → `test` → `runtime`, `tini`, `PUID`/`PGID`, CI: QEMU + obrazy AMD64/ARM64, test Docker Compose (start, healthcheck, trwałość wolumenu po restarcie, proces nie jako root), ZIP z kodem w wydaniu, wersje z myślnikiem jako przedpremierowe. |
| Dokumentacja | `README.md`, `docs/instalacja.md`, `SECURITY.md`, `docs/api/openapi.yaml`, `LICENSE`, `CHANGELOG.md` | OpenAPI obejmuje wszystkie 71 tras API (sprawdza to test). |
| Migracja 5 → 6 | `src/server/migrations.mjs` | `translation_profiles.naming`, `jobs.pause_reason`, `usage_events.cost_estimated`; automatyczna kopia przed migracją jak dotąd. |

## Testy

Uruchomione:

```
npx -y node@24 --test "test/*.test.mjs"    # Node v24.22.3
ℹ pass 73
ℹ fail 0
```

Nowe w `test/beta.test.mjs`: nazwy i szablony, konwersje, tryb dwujęzyczny (także ASS), CSV, SSRF (adresy, http, przekierowanie, limit rozmiaru, fałszywy DNS wskazujący adres prywatny), budżet (rezerwacja, równoległe rezerwacje, limity, tryb ścisły, waluta, koszt szacowany), SSE (izolacja właściciela, grupowanie), test integracyjny na prawdziwym serwerze (szablon + VTT + tryb dwujęzyczny, pauza budżetowa z dokładnie jednym wysłanym zapytaniem i wznowienie, CSV, kopia bazy, eksport i import konfiguracji na nowej instancji z innym `APP_SECRET`, odrzucony import nic nie zmienia), limity uploadu, CSRF, 401, CSP, brak `innerHTML`/`eval` i skryptów inline w interfejsie, pokrycie OpenAPI.

E2E w Chrome (Playwright, serwer dostawcy symulowany, bez kosztów):
- 12 plików → szablon `{name}.{source}-{lang}` + VTT + dwujęzyczne + własna nazwa jednego pliku → pauza na limicie zadania z komunikatem → zdjęcie limitu i wznowienie → ZIP z 12 plikami VTT (tłumaczenie nad oryginałem);
- import CSV w Windows-1250 z polskimi nagłówkami, eksport CSV;
- kopia bazy z panelu, eksport konfiguracji z zaszyfrowanym kluczem (klucz jawny nie występuje w pliku);
- Foldery: skan dwóch folderów z postępem przez SSE → filtr „Bez PL” → format ASS → dry run → zapis `*.pl.ass` obok filmów;
- przełączenie na EN + ciemny motyw, widok mobilny 390 px bez poziomego przewijania; brak błędów w konsoli.

Docker (GitHub Actions, przebieg dla commita `685f10f`): testy na Node 24, obraz `runtime` (AMD64) uruchomiony przez Docker Compose z plikiem `docker-compose.yml` z repozytorium — stan `healthy`, logowanie, zapis danych, restart kontenera i odczyt tych samych danych (trwałość wolumenu), proces nie działa jako root. Potem zbudowano i wypchnięto `ghcr.io/gadziunet/subflow:v2` dla `linux/amd64` i `linux/arm64`. Lokalnie obrazu nie dało się zbudować (rejestr Docker Hub zablokowany w środowisku roboczym).

## Czego nie sprawdzono (do testów właściciela po becie)

- Obraz ARM64 jest budowany przez QEMU i publikowany, ale nie był uruchamiany.
- Docker na prawdziwym serwerze, Portainer, Synology, Unraid, reverse proxy (Caddy/nginx z SSE).
- Zapis na udziałach SMB/NFS.
- Prawdziwe API (Scaleway i inne) oraz prawdziwe Emby — tylko serwery symulowane.
- Zgodność kosztów z fakturą dostawcy.

## Znane ograniczenia

- Rezerwacje budżetu są w pamięci procesu: po restarcie nie ma zapytań w locie, więc nic nie ginie, ale aplikacja musi działać w jednej replice (jak cała kolejka).
- Limit dotyczy kosztów policzonych z cenników w aplikacji. Zapytania bez ceny w trybie nieścisłym nie są liczone (widać to w Przeglądzie i w zakładce Budżet).
- Wychodzący serwer proxy (`HTTPS_PROXY`) nie jest obsługiwany przez połączenia do dostawców.
- Tryb dwujęzyczny i konwersja nie są dostępne w edytorze — edytor zawsze pokazuje wynik w formacie źródła.
- Import konfiguracji nadpisuje elementy o tych samych identyfikatorach; nie ma trybu „tylko dodaj”.
- Przywrócenie samej bazy z kopii wymaga zatrzymania kontenera (procedura w README); w panelu jest tylko pobieranie.

## Wersja

`package.json`: `2.0.0-beta.1`. Wydanie (tag `v2.0.0-beta.1`) tworzy właściciel ręcznie; CI sprawdzi zgodność tagu z wersją, zbuduje obrazy i doda ZIP do wydania.
