# Installing SubFlow 2.0

[Polska instrukcja](instalacja.md) · [docker-compose.yml](../docker-compose.yml)

SubFlow 2.0 is a **beta**. Use the published image `ghcr.io/gadziunet/subflow:v2` to install it without cloning the repository or building an image. The stable 1.0.7 release uses a different data layout; back up your data and read the upgrade instructions in the [README](../README.md#aktualizacja-z-1x) before switching from 1.x.

## Quick install — copy and paste

1. Copy the complete [docker-compose.yml](../docker-compose.yml) into your Docker Compose stack editor (for example Portainer, Stackmoor or Docker Compose Manager), or save it as `docker-compose.yml` in a local directory.
2. Set the following stack environment variables or create a local `.env` file next to the Compose file:

   ```dotenv
   APP_SECRET=CHANGE_ME
   ADMIN_PASSWORD=CHANGE_ME
   ```

   Replace both placeholders. Generate a random secret with `openssl rand -hex 32`; choose an owner password of at least 12 characters. Keep `APP_SECRET` unchanged after installation. In a local `.env`, single-quote passwords containing special characters such as `$`. Never commit or share the populated file.

   If your editor has no separate environment-variable input, replace the two corresponding interpolation expressions inside the Compose `environment` section with your own quoted values. Keep the saved configuration private.

3. Deploy the stack using your stack manager, or run `docker compose up -d`.
4. Open the WebUI and sign in as `admin` (or your chosen `ADMIN_USER`). Add a translation provider in **Settings → Providers**.

The default published port is `127.0.0.1:8080` on the Docker host. For access from a trusted local network, explicitly set `BIND_ADDRESS=0.0.0.0` and restrict access with your firewall. For Internet access, use an HTTPS reverse proxy.

### General rules

- Use one container and one persistent data volume mounted at `/data`. Do not run multiple replicas.
- Do not mount the host's root filesystem (`/`) or `/var/run/docker.sock`. Mount only media folders that should be visible in **Folders**.
- The process runs as `PUID:PGID` (default `1000:1000`). That user must be able to write to `/data` and any media folder where translated subtitles should be saved. Set appropriate ownership or group permissions instead of using `chmod 777`.
- The [example environment file](../.env.example) lists optional variables. Provider API keys supplied at first start are imported into the application; change them in the web interface afterwards. The password environment variable is needed only for initial account creation.

## Linux (Docker Compose)

You only need the Compose file and your environment variables:

```sh
mkdir -p subflow
cd subflow
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/gadziunet/subflow/v2/docker-compose.yml
openssl rand -hex 32
nano .env
# Set APP_SECRET to the generated secret and define ADMIN_PASSWORD.
docker compose up -d
docker compose logs -f
```

To update, back up your data and run:

```sh
docker compose pull
docker compose up -d
```

Keep your original `APP_SECRET`. If you change it after installation, stored API keys cannot be decrypted.

### Using a UID other than 1000

The named volume initially receives the image's data directory ownership (UID 1000). To use a different UID/GID, set `PUID` and `PGID` and use a prepared host directory instead of the named volume:

```yaml
    volumes:
      - ./data:/data
```

```sh
mkdir -p data && sudo chown 1026:100 data
```

Replace the example UID and GID with your actual values.

## Portainer and Stackmoor

1. In Portainer, open **Stacks → Add stack → Web editor**. In Stackmoor, create a new Docker Compose stack.
2. Paste the complete [docker-compose.yml](../docker-compose.yml).
3. In the stack's environment variables, set `APP_SECRET`, `ADMIN_PASSWORD`, and optionally `BIND_ADDRESS`, `PUID`, `PGID`, `ALLOW_PRIVATE_HOSTS` or `MEDIA_ROOTS`.
4. Optionally add a media mount, for example `/srv/multimedia:/media`, in the `volumes` list.
5. Deploy the stack. For access from your trusted LAN, explicitly configure the listening address and firewall.

No Git checkout, build context or container-side `.env` file is needed. The Compose file passes the stack's variables using its `environment` section.

## Synology (Container Manager)

1. Create a folder such as `/volume1/docker/subflow` and save [docker-compose.yml](../docker-compose.yml) and a local `.env` there.
2. Determine the UID/GID of the user with access to your media (SSH: `id username`; for example `1026:100`). Set `PUID` and `PGID`.
3. Instead of the named volume, mount your data folder as `/volume1/docker/subflow/data:/data` and give that directory the appropriate owner.
4. Optionally mount `/volume1/video:/media`. It will appear as the default media root without configuring `MEDIA_ROOTS`.
5. In **Container Manager → Project → Create**, select the directory and Compose file.
6. For Internet access, configure an HTTPS reverse proxy in DSM. Set `SECURE_COOKIE=true` and set `TRUSTED_PROXY` to the actual reverse proxy IP as seen by the container; do not blindly copy an example value.

## Unraid

### Template (recommended)

The repository includes [unraid/subflow.xml](../unraid/subflow.xml), which uses `ghcr.io/gadziunet/subflow:v2` and the same hardening measures as Compose (read-only filesystem, no-new-privileges, memory and process limits).

You do not need to prepare the data directory yourself with the template. The container starts as root briefly to set ownership of `/data` to `PUID:PGID` (default `99:100`, nobody:users), then runs the application as that user. It uses only the required capabilities `CHOWN`, `SETUID`, `SETGID` and `DAC_READ_SEARCH` during that initialization. The application drops privileges, media directory ownership is not modified, and `PUID=0` is refused.

1. Download the template into the user templates directory:

   ```sh
   wget -O /boot/config/plugins/dockerMan/templates-user/my-SubFlow.xml \
     https://raw.githubusercontent.com/gadziunet/subflow/v2/unraid/subflow.xml
   ```

   Alternatively, copy the file manually through the `flash` share to `config/plugins/dockerMan/templates-user/`. The image is public, so registry sign-in is not required.

2. Open **Docker → Add Container → Template → SubFlow**. Configure:
   - `APP_SECRET` — output of `openssl rand -hex 32`; keep it unchanged after installation.
   - `ADMIN_PASSWORD` — at least 12 characters.
   - Optionally, the media folder (the current template labels it **Folder z filmami**), e.g. `/mnt/user/multimedia`. It will appear in **Folders** as the default media root.
   - For several separate shares, use *Add another Path* to mount each share (e.g. `/mnt/user/anime` → `/anime`). Set `MEDIA_ROOTS` in advanced settings, for example `Multimedia=/media,Anime=/anime`.
3. Click **Apply**, then open *WebUI* from the container menu.

Saving subtitles beside films requires write access for `99:100`; verify the permissions of your Unraid shares. The template has not yet been tested on a real Unraid system in the documented beta testing.

### Docker Compose

1. Use the Docker Compose Manager plugin (Community Applications) or the terminal.
2. Paste or save the ready-to-use [docker-compose.yml](../docker-compose.yml).
3. Set `APP_SECRET`, `ADMIN_PASSWORD`, `PUID=99` and `PGID=100`. Replace the named data volume with `/mnt/user/appdata/subflow:/data` (ensure ownership is `99:100`); optionally mount `/mnt/user/multimedia:/media`.
4. Configure LAN access if needed. Deploy the stack or run `docker compose up -d`.

## Reverse proxy with HTTPS

Set the following environment variables:

```dotenv
SECURE_COOKIE=true
TRUSTED_PROXY=172.18.0.1
```

The proxy address above is only an example. Use the actual IP address seen by the container. SubFlow accepts `X-Forwarded-For` only from a trusted proxy. Disable proxy buffering for the event stream at `/api/events` (SSE).

### Caddy

```caddyfile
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
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

These examples assume the reverse proxy can reach SubFlow on the Docker host's loopback port. Adjust the upstream address for your own network topology.

## Local services (Ollama, LibreTranslate, Emby)

Private addresses and plain HTTP are blocked by default to mitigate server-side request forgery (SSRF). Explicitly allow only the local services you intend to use:

```dotenv
ALLOW_PRIVATE_HOSTS=192.168.1.20,ollama,libretranslate
```

Include Docker Compose service names such as `ollama` when needed. Restart the container after changing this variable. HTTP redirects are not followed, and destination addresses are checked after DNS resolution.

## SMB/NFS shares

Mount the share on the host (through fstab, autofs, Synology or Unraid), then bind-mount the desired directory into the container. SubFlow does not store share credentials. Subtitle files are saved through a temporary file in the same directory and published without overwriting existing files; if hard links are unsupported, the application falls back to copying without overwriting. Writing to real SMB/NFS servers has not yet been tested as part of the beta.

## Building from source (developers only)

If you want to work with the local source code instead of the published image:

```sh
git clone --branch v2 https://github.com/gadziunet/subflow.git
cd subflow
cp .env.example .env
# Set APP_SECRET and ADMIN_PASSWORD.
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

The override uses a separate local image named `subflow:local`. The usual installation does not require this step.
