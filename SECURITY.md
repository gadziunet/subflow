# Bezpieczeństwo SubFlow

## Zgłaszanie podatności

Nie zgłaszaj podatności w publicznych zgłoszeniach (Issues). Użyj prywatnego zgłoszenia na GitHubie: zakładka **Security → Report a vulnerability** w repozytorium. Opisz wersję, konfigurację (bez kluczy i haseł) i kroki do odtworzenia. Projekt jest rozwijany hobbystycznie — odpowiedź może potrwać kilka dni.

Wspierana jest najnowsza wersja z gałęzi `main` (2.0 beta) oraz ostatnie wydanie 1.x do czasu wydania stabilnej 2.0.

## Model zagrożeń w skrócie

SubFlow to aplikacja dla **jednego właściciela** na własnym serwerze. Nie jest usługą wieloużytkownikową: nie ma rejestracji ani trybu anonimowego. Kto zna hasło właściciela, ma dostęp do wszystkiego, co aplikacja widzi.

Co aplikacja robi:

- **Logowanie** zawsze wymagane. Hasło: scrypt z losową solą. Sesja w ciasteczku `HttpOnly`, `SameSite=Strict`, `Secure` przy `SECURE_COOKIE=true`. Każda zmiana stanu wymaga tokenu CSRF w nagłówku. Limit prób logowania. `X-Forwarded-For` jest brany pod uwagę tylko od adresu z `TRUSTED_PROXY`.
- **Klucze API** szyfrowane w bazie AES-256-GCM (losowy nonce) kluczem wyprowadzonym z `APP_SECRET`, który nie jest zapisany w bazie. API zwraca tylko końcówkę klucza. Klucze nie trafiają do logów, przeglądarki ani `localStorage`. Eksport konfiguracji zawiera klucze tylko na życzenie, zaszyfrowane hasłem podanym przez właściciela (scrypt + AES-256-GCM).
- **Połączenia wychodzące** (dostawcy, Emby): tylko `https`, adresy prywatne, loopback, link-local i metadanych chmury blokowane — również gdy publiczna nazwa wskazuje taki adres w DNS (sprawdzenie w chwili łączenia). Wyjątki tylko dla hostów jawnie wpisanych w `ALLOW_PRIVATE_HOSTS`. Przekierowania nie są wykonywane, więc klucz nie trafi do innego hosta. Limit czasu i rozmiaru odpowiedzi.
- **Pliki**: SubFlow widzi tylko foldery z `MEDIA_ROOTS`. Klient podaje identyfikator folderu i ścieżkę względną; `..`, ścieżki absolutne i dowiązania symboliczne wychodzące poza folder są odrzucane, ścieżka jest sprawdzana ponownie przed odczytem i zapisem. Pliki wideo i napisy źródłowe nie są nigdy zmieniane ani usuwane. Nowe napisy są publikowane atomowo bez nadpisywania istniejących plików. FFmpeg/FFprobe uruchamiane bez powłoki, z limitem czasu.
- **Treść napisów** jest traktowana jako dane: w interfejsie wyświetlana jako tekst (bez HTML), w zapytaniu do modelu oddzielona od instrukcji, a odpowiedź modelu jest walidowana (identyfikatory, znaczniki, kompletność). Model nie może uruchamiać narzędzi.
- **Nagłówki**: Content-Security-Policy bez skryptów inline, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`.
- **Kontener**: aplikacja działa jako użytkownik bez uprawnień roota (w szablonie Unraid kontener startuje jako root tylko po to, by nadać `/data` właściciela `PUID:PGID`, i od razu zmienia użytkownika), system plików tylko do odczytu, `cap_drop: ALL`, `no-new-privileges`, limity pamięci i procesów, domyślnie port tylko na `127.0.0.1`.

## Czego aplikacja nie gwarantuje

- Limit budżetu działa po stronie SubFlow. Nie zastępuje limitów u dostawcy i nie gwarantuje wysokości faktury.
- Usunięcie zadań nie gwarantuje fizycznego wymazania danych z kopii zapasowych ani z plików WAL SQLite.
- Treść dialogów jest wysyłana do wybranego dostawcy i podlega jego zasadom przetwarzania danych.
- Wystawienie instancji do Internetu bez HTTPS i bez reverse proxy nie jest wspierane.

## Dobre praktyki dla właściciela instancji

- `APP_SECRET` losowy (`openssl rand -hex 32`), przechowywany poza repozytorium; nie zmieniaj go po instalacji.
- Hasło właściciela co najmniej 12 znaków, inne niż gdzie indziej.
- Do Internetu tylko przez reverse proxy z HTTPS, `SECURE_COOKIE=true` i poprawnym `TRUSTED_PROXY`.
- Udostępniaj kontenerowi tylko potrzebne foldery, z prawami zapisu dla jednego użytkownika (bez `chmod 777`).
- Regularnie pobieraj kopię bazy i przechowuj ją poza serwerem.
