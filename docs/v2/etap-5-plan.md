# SubFlow 2.0 — Etap 5: plan

Zakres ustalony 28.11.2026. Wszystkie punkty realizowane razem w Etapie 5.

## Z planu specyfikacji

1. Docker: obraz wieloetapowy, AMD64 i ARM64, healthcheck, użytkownik bez uprawnień roota, instrukcje: Linux, Portainer (Git lub opublikowany obraz), Synology, Unraid, reverse proxy z HTTPS, aktualizacja.
2. Bezpieczeństwo: ochrona SSRF dla adresów dostawców i Emby (DNS, przekierowania, adresy prywatne tylko jawnie dozwolone), testy XSS, limitów wgrywania i path traversal, `SECURITY.md`.
3. Kopia zapasowa i przywracanie z panelu: baza SQLite (bezpieczna kopia online), eksport ustawień, klucze tylko jawnie i zaszyfrowane, import z walidacją i w transakcji.
4. Widoki Przegląd (rzeczywiste statystyki) i Kolejka.
5. Dokumentacja API (OpenAPI), licencja MIT, instrukcja aktualizacji, oznaczenie wersji jako beta.

## Dodane przez właściciela

6. Limity budżetu w walucie: na zadanie, dzień i miesiąc; rezerwacja szacowanego kosztu przed zapytaniem; zatrzymanie przy braku budżetu lub nieznanej cenie w trybie ścisłym.
7. Postęp na żywo przez SSE (z zapasowym odpytywaniem).
8. Szablony nazw (`{name}`, `{lang}`, `{source}`, `{engine}`), jawna konwersja SRT↔ASS↔VTT z ostrzeżeniem o utracie stylów, napisy dwujęzyczne.
9. Import i eksport słowników (CSV).

## Po becie (testy właściciela)

- Obraz przez Docker Compose na własnym serwerze.
- Prawdziwy Scaleway (test próbki).
- Zapis napisów na udziale SMB/NFS.
- Prawdziwe Emby.
