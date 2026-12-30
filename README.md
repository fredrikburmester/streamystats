# Streamystats

Streamystats is a statistics service for Jellyfin, providing analytics and data visualization. 📈 Built with modern advanced frameworks.

> This is a personal hobby project, so please don't expect rapid development. Even though I am a full-time experienced developer, this project is prone to bugs, and **I am using** AI-assisted development for tasks ranging from PR reviews to refactoring and coding new features.

## Features

- Dashboard with overview statistics, live sessions, recommendations, and more
- User-specific watch history and statistics
- Library statistics
- Watch time graphs with advanced filtering
- Client statistics
- Multi-server and user support
- AI chat with your library and get watch recommendations
- Embedding supported watch recommendations
- Supported by Janitorr (beta)
- Import data from Jellystat and Playback Reporting Plugin to get started

### Embeddings

Library items are embedded using OpenAI-compatible APIs **if enabled**, supporting multiple models and custom configurations. Embeddings are stored in vectorchord with support for any dimension, allowing you to use any embedding model. The system automatically creates vector indexes optimized for similarity search.

### AI Chat

Interactive chat interface. Supports multiple providers out of the box with any OpenAI-compatible API.

The chat includes function calling with 13 specialized tools:

- Personalized recommendations based on watch history
- Semantic library search using embeddings
- Watch statistics and most-watched content
- Shared recommendations for multiple users
- Genre filtering and top-rated items
- Recently added content discovery

### AI Recommendations

Recommendations use vector similarity (cosine distance) to find content similar to your watch history. The system analyzes your viewing patterns and suggests movies and series. Each recommendation includes explanations showing which watched items led to the suggestion.

## Roadmap

- [x] Individual item statistics
- [x] More statistics
- [x] Only sync certain libraries
- [x] More AI tools for better chat

## Getting started

### Supported Jellyfin versions

Streamystats uses only Jellyfin's current REST API with `Authorization: MediaBrowser` headers, so it keeps working on servers that have legacy authorization disabled. It is tested against Jellyfin 12.0 and 10.11; 10.10.7, the oldest release Jellyfin supports upgrading from, should work as well.


> Playback reporting plugin is no longer needed and Streamystats solely relies on the Jellyfin API for statistics.

### Docker

1. Install Docker and Docker Compose if you haven't already.
2. Copy the `docker-compose.yml` file to your desired location. Use tag `:latest` (read more below in [Version Tags](#version-tags)).
3. Change any ports if needed. Default web port is `3000`.
4. Change the `SESSION_SECRET` in the `docker-compose.yml` file to a random string. You can generate one with `openssl rand -hex 64`.
5. Start the application with `docker-compose up -d`
6. Open your browser and navigate to `http://localhost:3000`
7. Follow the setup wizard to connect your Jellyfin server.

First time load can take a while, depending on the size of your library.

The `nextjs_image_cache` volume keeps resized posters across updates. It is optional; without it they are fetched from Jellyfin and resized again after each update.

### Reverse proxy

Streamystats only accepts a sign-in or a saved setting when the address in your browser matches the host the proxy passes on. When it doesn't, signing in fails and the log says `x-forwarded-host header ... does not match origin header`. Have the proxy send the public address:

```nginx
# nginx
location / {
    proxy_pass http://192.168.1.10:3000;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Caddy (`reverse_proxy 192.168.1.10:3000`) and Traefik send these by themselves. In Traefik, leave `passHostHeader` on, and with another proxy in front of either, add that one to `trusted_proxies` (Caddy) or `forwardedHeaders.trustedIPs` (Traefik).

If you can't change what the proxy sends, set `PUBLIC_URL` on the web app (or the AIO container) to the address you open in the browser, for example `PUBLIC_URL=https://streamystats.example.com`, and restart it. Only pages opened at exactly that address are let through, so include the port if there is one.

### Secrets from files

The secrets below can also be read from a file by appending `_FILE` to their name (for example `SESSION_SECRET_FILE=/run/secrets/session_secret`). This works with [Docker secrets](https://docs.docker.com/compose/how-tos/use-secrets/), Kubernetes secret volumes or a Vault/OpenBao agent, in the AIO image as well as the separate `nextjs` and `job-server` images. It follows the official postgres image convention: setting both `VAR` and `VAR_FILE` is an error, and trailing newlines in the file are ignored.

| Variable | Notes |
|----------|-------|
| `DATABASE_URL` | Optional. When not set, it is built from `POSTGRES_PASSWORD` and the `POSTGRES_*` settings below |
| `POSTGRES_PASSWORD` | Database password, URL-encoded into the connection string |
| `SESSION_SECRET` | Session signing secret |
| `INTERNAL_API_KEY` | Job server to web app key, defaults to `SESSION_SECRET` |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Server actions encryption key |

When `DATABASE_URL` is not set, the connection also uses `POSTGRES_USER` (default `postgres`), `POSTGRES_HOST` (default `localhost`, `vectorchord` in the provided `docker-compose.yml`), `POSTGRES_PORT` (default `5432`) and `POSTGRES_DB` (default `streamystats`). Keep `DATABASE_URL` unset when you use `POSTGRES_PASSWORD_FILE`, otherwise it takes precedence.

### Version Tags

Version tags (e.g., `v1.2.3`) are automatically generated on release. These tags provide stable, tested reference points for production use. I recommend pinning to specific version tags for stability.

The `:latest` tag always points to the latest commit on the main branch. It contains the most recent features and fixes. While typically stable, it may occasionally contain breaking changes.

### Rollbacks / Downgrades (Docker)

Database migrations are automated and handled by the **job-server container** (it runs migrations on startup before becoming healthy).

Streamystats does **not** perform automatic rollbacks/downgrades of the database schema for Docker users.

- **No Automatic Downgrade**: If you downgrade the Docker image version (for example changing the tag from `v1.95.0` back to `v1.94.0`), the database remains migrated to the newer version. The older application version will likely fail to start or behave incorrectly because it does not understand the newer schema.
- **Recommended Strategy**: The official and only supported method to “rollback” a deployment is to **restore a database backup**.
- **Important**: Always take a **database backup before updating** to a newer image version.

### Dockerless

Docker is currently the easiest and recommended way to run streamystats. However you can also run without docker.

[See the documentation](DOCKERLESS.md)

## Screenshots

<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 46 07" src="https://github.com/user-attachments/assets/bcb5c90a-082e-40c2-b567-842ae6c61cf0" />
<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 49 35" src="https://github.com/user-attachments/assets/3c3276ad-93b2-479b-a783-a1f1a7c9afb3" />
<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 49 24" src="https://github.com/user-attachments/assets/37fd7b49-aba8-445a-9042-228aeb28b848" />
<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 47 52" src="https://github.com/user-attachments/assets/0e554541-9aa6-4147-b998-2b7e99e0f797" />
<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 47 44" src="https://github.com/user-attachments/assets/0c78b616-216b-4c94-8c6d-cd818d264f74" />
<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 46 32" src="https://github.com/user-attachments/assets/5628c261-adb5-4e25-9dc9-97b12d161897" />
<img width="1625" height="1083" alt="Screenshot 2025-12-23 at 11 46 25" src="https://github.com/user-attachments/assets/79790df1-880a-47fb-8259-c22924343cb8" />

## Tech Stack

- Frontend: Next.js, React, TypeScript
- Backend: Hono with Bun v1.3
- Database: vectorchord (used for embeddings)
- Containerization: Docker

## License

Streamystats is released under the [MIT License](LICENSE).
