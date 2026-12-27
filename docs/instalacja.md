# Instalacja SubFlow 2.0

[English installation guide](installation.md) · [docker-compose.yml](../docker-compose.yml)

SubFlow 2.0 to wersja stabilna. Gotowy publiczny obraz `ghcr.io/gadziunet/subflow:latest` (najnowsze stabilne wydanie) pozwala zainstalować aplikację bez klonowania repozytorium i budowania obrazu.

## Szybka instalacja — kopiuj i wklej

1. Skopiuj zawartość [docker-compose.yml](../docker-compose.yml) do edytora stacka (np. Portainer, Stackmoor, Docker Compose Manager) lub zapisz ją w lokalnym pliku `docker-compose.yml`.
2. Ustaw zmienne środowiskowe stacka albo plik `.env` w tym samym katalogu. Minimalnie:

   ```dotenv
   APP_SECRET=CHANGE_ME
   ADMIN_PASSWORD=CHANGE_ME
   ```

   Zamień obie wartości. Sekret wygeneruj poleceniem `openssl rand -hex 32`; hasło powinno mieć minimum 12 znaków. Nie zmieniaj `APP_SECRET` po instalacji. W lokalnym pliku `.env` ujmij hasło w pojedyncze cudzysłowy, jeśli zawiera znaki specjalne, np. `$`. Nie publikuj pliku z sekretami.

   Jeśli edytor nie ma osobnych pól zmiennych, zastąp dwa odpowiednie wyrażenia w sekcji `environment` wartościami w cudzysłowach. Zachowaj konfigurację jako prywatną.

3. Uruchom stack przez przycisk Deploy/Apply lub wykonaj `docker compose up -d`.
4. Otwórz WebUI i zaloguj się jako `admin`. Dodaj dostawcę tłumaczeń w **Ustawienia → Dostawcy**.

Domyślnie port panelu jest dostępny wyłącznie na hoście (`127.0.0.1:8080`). Aby uzyskać dostęp z zaufanej sieci lokalnej, ustaw `BIND_ADDRESS=0.0.0.0` i ogranicz dostęp firewallem. Przy dostępie z Internetu skonfiguruj reverse proxy HTTPS.

Zasady wspólne:

- Jeden kontener, jeden trwały wolumen `/data`. Nie uruchamiaj kilku replik.
- Nie montuj `/` hosta ani `/var/run/docker.sock`. Udostępniaj tylko foldery z filmami, które mają być widoczne w zakładce **Foldery**.
- Proces działa jako `PUID:PGID` (domyślnie `1000:1000`). Ten użytkownik musi mieć prawo zapisu w `/data` i w folderach z filmami; nie używaj `chmod 777`.
- Opcjonalne klucze API z pliku [.env.example](../.env.example) są importowane przy pierwszym starcie. Późniejsze zmiany dostawców wykonuj w panelu.

## Linux (Docker Compose)

Zapisz plik compose z repozytorium:

```sh
mkdir -p subflow
cd subflow
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/gadziunet/subflow/main/docker-compose.yml
openssl rand -hex 32
nano .env
# Ustaw APP_SECRET (wygenerowany sekret) i ADMIN_PASSWORD.
docker compose up -d
docker compose logs -f
```

Aktualizacja: `docker compose pull && docker compose up -d`. Przed aktualizacją zrób kopię danych i zachowaj APP_SECRET.

### Inny UID niż 1000

Ustaw `PUID` i `PGID`. Przy innym UID zamiast nazwanego wolumenu możesz użyć wcześniej przygotowanego folderu:

```yaml
    volumes:
      - ./data:/data
```

```sh
mkdir -p data && sudo chown 1026:100 data
```

Wstaw właściwe wartości UID i GID.

## Portainer i Stackmoor

1. W Portainerze: **Stacks → Add stack → Web editor**. W Stackmoor: utwórz nowy stack Docker Compose.
2. Wklej cały [docker-compose.yml](../docker-compose.yml).
3. W zmiennych środowiskowych ustaw `APP_SECRET`, `ADMIN_PASSWORD` i opcjonalnie `BIND_ADDRESS`, `PUID`, `PGID`, `ALLOW_PRIVATE_HOSTS`, `MEDIA_ROOTS`.
4. Opcjonalnie dodaj pod `volumes` udział z filmami, np. `/srv/multimedia:/media`.
5. Kliknij Deploy. Jeśli panel ma być dostępny z LAN, ustaw świadomie `BIND_ADDRESS=0.0.0.0` i firewall.

Nie potrzebujesz repozytorium Git, kontekstu budowania ani pliku `.env` w kontenerze. Zmienne mogą pochodzić z edytora stacka.

## Synology (Container Manager)

1. Utwórz folder, np. `/volume1/docker/subflow`, i zapisz tam [docker-compose.yml](../docker-compose.yml) oraz lokalny `.env` ze zmiennymi.
2. Sprawdź UID/GID użytkownika mającego dostęp do filmów (SSH: `id nazwa_uzytkownika`, np. `1026:100`). Ustaw `PUID` i `PGID`.
3. Zamiast nazwanego wolumenu użyj `/volume1/docker/subflow/data:/data` i nadaj katalogowi danych właściwego właściciela.
4. Opcjonalnie podepnij `/volume1/video:/media`.
5. **Container Manager → Projekt → Utwórz**, wskaż folder i plik compose.
6. Przy dostępie z Internetu użyj reverse proxy HTTPS; ustaw `SECURE_COOKIE=true` i `TRUSTED_PROXY` na faktyczny adres IP proxy widziany przez kontener.

## Unraid

### Szablon (zalecane)

W repozytorium jest szablon `unraid/subflow.xml` z obrazem `ghcr.io/gadziunet/subflow:latest` i tymi samymi zabezpieczeniami co w compose (system plików tylko do odczytu, `no-new-privileges`, limity pamięci i procesów).

Folderu danych nie trzeba przygotowywać. Kontener startuje jako root tylko na chwilę: nadaje folderowi `/data` właściciela `PUID:PGID` (domyślnie `99:100`, nobody:users), a potem uruchamia aplikację już jako ten użytkownik. Ma do tego tylko uprawnienia `CHOWN`, `SETUID`, `SETGID` i `DAC_READ_SEARCH`; po zmianie użytkownika aplikacja nie ma żadnych. Foldery z filmami nie są zmieniane. `PUID=0` jest odrzucane.

1. Pobierz szablon do folderu szablonów użytkownika:

   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-SubFlow.xml \
     https://raw.githubusercontent.com/gadziunet/subflow/main/unraid/subflow.xml
   ```

   Możesz też skopiować plik ręcznie przez udział `flash` do `config/plugins/dockerMan/templates-user/`. Obraz jest publiczny, logowanie do rejestru nie jest potrzebne.

2. **Docker → Add Container → Template → SubFlow**. Uzupełnij:
   - `APP_SECRET` — wynik `openssl rand -hex 32` (nie zmieniaj po instalacji),
   - `ADMIN_PASSWORD` — min. 12 znaków,
   - opcjonalnie **Folder z filmami**: cały udział, np. `/mnt/user/multimedia`. Nic więcej nie trzeba — w zakładce **Foldery** będzie „Multimedia” z podfolderami.
     Kilka osobnych udziałów: każdy dodaj przyciskiem *Add another Path* (np. `/mnt/user/anime` → `/anime`) i wpisz wszystkie w `MEDIA_ROOTS` (ustawienia zaawansowane): `Multimedia=/media,Anime=/anime`.
3. **Apply**, potem *WebUI* z menu kontenera.

Zapis napisów obok filmów wymaga prawa zapisu dla `99:100` — na udziałach Unraid jest to zwykle domyślne. Szablon nie był jeszcze testowany na prawdziwym Unraid.

### Docker Compose

1. Zainstaluj wtyczkę **Docker Compose Manager** (Community Applications) albo użyj terminala.
2. Wklej lub zapisz gotowy [docker-compose.yml](../docker-compose.yml).
3. Ustaw zmienne `APP_SECRET`, `ADMIN_PASSWORD`, `PUID=99`, `PGID=100`; zamiast nazwanego wolumenu podepnij `/mnt/user/appdata/subflow:/data` (folder z właścicielem `99:100`). Opcjonalnie filmy: `/mnt/user/multimedia:/media`. Skonfiguruj dostęp z LAN, jeśli jest potrzebny.
4. Uruchom stack (`docker compose up -d` lub Deploy).

## Reverse proxy z HTTPS

W `.env` zawsze:

```
SECURE_COOKIE=true
TRUSTED_PROXY=172.18.0.1     # adres IP proxy widziany przez kontener
```

Aplikacja ufa `X-Forwarded-For` tylko od `TRUSTED_PROXY`. Strumień zdarzeń `/api/events` (SSE) wymaga wyłączenia buforowania w proxy.

### Caddy

```
subflow.example.com {
    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

### nginx

```nginx
server {
    listen 443 ssl;
    server_name subflow.example.com;
    ssl_certificate     /etc/letsencrypt/live/subflow.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/subflow.example.com/privkey.pem;
    client_max_body_size 40m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
    location /api/events {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

## Lokalne usługi (Ollama, LibreTranslate, Emby)

Połączenia do adresów prywatnych i zwykłe `http://` są domyślnie blokowane (ochrona SSRF). Dopisz konkretne hosty:

```
ALLOW_PRIVATE_HOSTS=192.168.1.20,ollama,libretranslate
```

Nazwy usług z tego samego pliku compose (np. `ollama`) też trzeba dopisać. Zmiana wymaga restartu kontenera. Przekierowania HTTP nigdy nie są wykonywane, a każdy adres jest sprawdzany także po rozwiązaniu DNS.

## Udziały SMB/NFS

Montuj udział na hoście (fstab, autofs, Synology/Unraid robią to same) i podaj kontenerowi zwykły bind mount. SubFlow nie przechowuje haseł udziałów. Zapis napisów odbywa się przez plik tymczasowy w tym samym folderze i atomowe dowiązanie bez nadpisywania; na udziałach bez dowiązań twardych aplikacja używa kopii z flagą „nie nadpisuj”. Zapis na SMB/NFS nie był jeszcze testowany na prawdziwym serwerze.


## Budowanie ze źródeł (dla deweloperów)

Po sklonowaniu gałęzi `main`, przygotuj `.env`, a następnie użyj:

```sh
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

To używa lokalnego obrazu `subflow:local`. Standardowa instalacja nie wymaga tego kroku.
