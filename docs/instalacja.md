# Instalacja SubFlow 2.0 — szczegóły

Podstawowa instalacja jest w [README](../README.md#instalacja-docker-compose). Tu są wskazówki dla konkretnych systemów. Wszystkie adresy i nazwy w przykładach są przykładowe (`example.com`, `192.168.1.x`).

Zasady wspólne:

- Jeden kontener, jeden trwały wolumen `/data`. Nie uruchamiaj kilku replik.
- Nie montuj `/` hosta ani `/var/run/docker.sock`. Udostępniaj tylko foldery z filmami, które mają być widoczne w zakładce **Foldery**.
- Proces działa jako `PUID:PGID` (domyślnie `1000:1000`). Ten użytkownik musi móc pisać w `/data` i w folderach z filmami. Zamiast `chmod 777` nadaj właściciela albo wspólną grupę.
- Domyślnie aplikacja nasłuchuje tylko na `127.0.0.1:8080`. Do sieci lokalnej wystaw ją świadomie (`BIND_ADDRESS=0.0.0.0` + firewall), do Internetu tylko przez reverse proxy z HTTPS.

## Linux (Docker Compose)

```sh
git clone https://github.com/gadziunet/subflow.git
cd subflow
cp .env.example .env
openssl rand -hex 32        # wklej jako APP_SECRET
nano .env                   # ADMIN_PASSWORD, opcjonalnie MEDIA_ROOTS, PUID/PGID
docker compose up -d --build
docker compose logs -f
```

### Inny UID niż 1000

Nazwany wolumen `subflow-data` dostaje właściciela z obrazu (UID 1000). Jeśli ustawiasz inny `PUID`, użyj zamiast niego folderu na hoście:

```yaml
    volumes:
      - ./data:/data
```

```sh
mkdir -p data && sudo chown 1026:100 data    # wartości PUID:PGID z .env
```

## Portainer

**Stacks → Add stack → Repository**:

1. Repository URL: `https://github.com/gadziunet/subflow`, reference: `refs/heads/v2`, compose path: `docker-compose.yml`. Portainer zbuduje obraz z repozytorium (dla prywatnego repozytorium podaj token z prawem odczytu).
2. **Environment variables**: dodaj co najmniej `APP_SECRET` (64 znaki z `openssl rand -hex 32`), `ADMIN_PASSWORD`, opcjonalnie `MEDIA_ROOTS`, `PUID`, `PGID`, `ALLOW_PRIVATE_HOSTS`. Plik `docker-compose.yml` czyta `.env` (`env_file`); w Portainerze utwórz go opcją „Load variables from .env file” albo zamień `env_file` na sekcję `environment`.
3. Foldery z filmami dopisz w edytorze stacka w `volumes`, np. `- /srv/media/seriale:/media/seriale`.

Obraz z rejestru zamiast budowania: w `docker-compose.yml` zamień sekcję `build` na `image: ghcr.io/gadziunet/subflow:v2` (tag publikowany przez CI z gałęzi `v2`; po wydaniu bety także `2.0.0-beta.1`). Dopóki repozytorium jest prywatne, rejestr wymaga logowania (Registries → GitHub, token z prawem `read:packages`).

## Synology (Container Manager)

1. Utwórz folder, np. `/volume1/docker/subflow`, i skopiuj do niego repozytorium (albo samo `docker-compose.yml`, `.env.example` z `image:` zamiast `build:`).
2. Sprawdź UID/GID użytkownika, który ma dostęp do folderu z filmami (SSH: `id nazwa_uzytkownika`, zwykle np. `1026:100`). Wpisz je jako `PUID` i `PGID` w `.env`.
3. Użyj folderu na dane zamiast nazwanego wolumenu: `- /volume1/docker/subflow/data:/data` i nadaj mu tego właściciela (`chown 1026:100`).
4. Foldery z filmami: `- /volume1/video/seriale:/media/seriale`, w `.env` `MEDIA_ROOTS=Seriale=/media/seriale`.
5. **Container Manager → Projekt → Utwórz**, wskaż folder i `docker-compose.yml`.
6. Dostęp z Internetu: **Panel sterowania → Portal logowania → Zaawansowane → Odwrotny serwer proxy**, HTTPS z certyfikatem, cel `http://localhost:8080`. W `.env`: `SECURE_COOKIE=true`, `TRUSTED_PROXY` = adres, z którego proxy łączy się z kontenerem (widoczny w logu przy logowaniu albo bramka sieci Dockera, np. `172.17.0.1`).

## Unraid

### Szablon (zalecane)

W repozytorium jest szablon `unraid/subflow.xml` z obrazem `ghcr.io/gadziunet/subflow:v2` i tymi samymi zabezpieczeniami co w compose (system plików tylko do odczytu, `no-new-privileges`, limity pamięci i procesów).

Folderu danych nie trzeba przygotowywać. Kontener startuje jako root tylko na chwilę: nadaje folderowi `/data` właściciela `PUID:PGID` (domyślnie `99:100`, nobody:users), a potem uruchamia aplikację już jako ten użytkownik. Ma do tego tylko uprawnienia `CHOWN`, `SETUID`, `SETGID` i `DAC_READ_SEARCH`; po zmianie użytkownika aplikacja nie ma żadnych. Foldery z filmami nie są zmieniane. `PUID=0` jest odrzucane.

1. Pobierz szablon do folderu szablonów użytkownika:

   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-SubFlow.xml \
     https://raw.githubusercontent.com/gadziunet/subflow/v2/unraid/subflow.xml
   ```

   Dopóki repozytorium jest prywatne, link nie zadziała — skopiuj plik ręcznie (np. przez udział `flash`: `config/plugins/dockerMan/templates-user/`). Wtedy obraz też jest prywatny: zaloguj się raz w terminalu `docker login ghcr.io` (token GitHub z uprawnieniem `read:packages`).

2. **Docker → Add Container → Template → SubFlow**. Uzupełnij:
   - `APP_SECRET` — wynik `openssl rand -hex 32` (nie zmieniaj po instalacji),
   - `ADMIN_PASSWORD` — min. 12 znaków,
   - opcjonalnie **Folder z filmami**, np. `/mnt/user/media/seriale` → `/media/seriale`, oraz `MEDIA_ROOTS=Seriale=/media/seriale`.
     Kolejne foldery dodasz przyciskiem *Add another Path* i wpisem w `MEDIA_ROOTS` po przecinku.
3. **Apply**, potem *WebUI* z menu kontenera.

Zapis napisów obok filmów wymaga prawa zapisu dla `99:100` — na udziałach Unraid jest to zwykle domyślne. Szablon nie był jeszcze testowany na prawdziwym Unraid.

### Docker Compose

1. Zainstaluj wtyczkę **Docker Compose Manager** (Community Applications) albo użyj terminala.
2. Skopiuj repozytorium, np. do `/mnt/user/appdata/subflow-src`.
3. W `.env`: `PUID=99`, `PGID=100`, dane w `- /mnt/user/appdata/subflow:/data` (folder z właścicielem `99:100`), filmy np. `- /mnt/user/media/seriale:/media/seriale`.
4. Uruchom stack (`docker compose up -d --build`).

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
