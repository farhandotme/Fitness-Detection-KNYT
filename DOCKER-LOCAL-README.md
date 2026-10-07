# KNYT Fitness - Local Docker Setup

This package is for running the full application locally on another computer.
It is not a production deployment.

## Services

- Frontend: http://localhost:5173
- Competition backend: http://localhost:4000
- Detection backend: http://localhost:8000
- MongoDB: localhost:27017
- Redis: localhost:6379

## Start

From the folder containing `docker-compose.yml`:

```bash
docker compose down
docker compose up --build -d
```

Check status:

```bash
docker compose ps
```

Logs:

```bash
docker compose logs -f competition-backend
docker compose logs -f detection-backend
docker compose logs -f frontend
```

## Admin signup

The local signup code is:

```text
secret
```

It comes from the root `.env`:

```env
ADMIN_SIGNUP_CODE=secret
```

## Local uploads

Event cover images and avatars use local Docker storage by default:

```env
UPLOAD_STORAGE=local
LOCAL_UPLOAD_DIR=/app/uploads
PUBLIC_API_BASE_URL=http://localhost:4000
```

Uploads are persisted in the `upload_data` Docker volume.

Cloudinary is optional and is not required for local use.

## Important Docker networking rule

Inside containers, MongoDB and Redis are reached using Docker service names:

```text
mongodb://mongo:27017/exercise_competition
redis://redis:6379
```

The browser, however, connects to published host ports:

```text
http://localhost:4000
ws://localhost:8000
```

## If an old build is cached

Use:

```bash
docker compose build --no-cache competition-backend frontend

docker compose up -d
```

Do **not** use `docker compose down -v` unless you intentionally want to delete
MongoDB, Redis, and uploaded-file data.


## Local browser routing

For local Docker use, the browser talks only to `http://localhost:5173`. The frontend nginx container reverse-proxies `/api/` and `/uploads/` to the competition backend, `/socket.io/` to Socket.IO, and `/ws/` to the FastAPI detection service. This keeps browser requests same-origin and avoids image CORS/CORP problems.

Event cover images and player avatar images use local Docker storage by default and are persisted in the `upload_data` volume. New local uploads return relative `/uploads/...` URLs, so they continue to work even if the app is opened as `127.0.0.1:5173` instead of `localhost:5173`.
