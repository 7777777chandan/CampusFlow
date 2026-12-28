# CampusFlow API

The backend for CampusFlow, which replaces the group-chat posters, Google Forms and spreadsheets that student clubs use to run events.

- **Students** discover events, save them, register, join a waitlist when an event is full, and get notified when something changes.
- **Organizers** prepare drafts, publish them, ask sign-up questions, manage participants, send announcements and check people in at the door.
- **Admins** verify clubs, so nobody can publish in the name of a chapter they don't belong to.

More documents: [DESIGN.md](DESIGN.md) (architecture and decisions) and [AI_USE.md](AI_USE.md) (how AI was used).

## Tech stack

| Choice | Why |
|---|---|
| **TypeScript on Node.js 22** | Types catch mistakes before the code runs. |
| **Express 5** | Small and widely known. It forwards errors from async handlers by itself. |
| **PostgreSQL 16** | The data is relational, and seat allocation needs transactions and row locks. Search is built in. |
| **Plain SQL (`pg`)**, no ORM | Locking and waitlist queries are the core of this project, so they stay visible. |
| **Zod** | One schema validates the request, provides the TypeScript type and generates the API docs. |
| **Vitest + Supertest** | Tests send real HTTP requests and use a real database. |

## Run it locally

You need Node.js 22 or newer, and Docker (or your own PostgreSQL 16).

```bash
npm install
```
```bash
cp .env.example .env
```
```bash
docker compose up -d db
```
```bash
npm run migrate
```
```bash
npm run seed
```
```bash
npm run dev
```

Open **http://localhost:3000/docs** for the interactive API documentation.

<details>
<summary>Without Docker</summary>

Create the user and both databases in your own PostgreSQL, then continue with `npm run migrate`:

```sql
CREATE ROLE campusflow LOGIN PASSWORD 'campusflow';
CREATE DATABASE campusflow OWNER campusflow;
CREATE DATABASE campusflow_test OWNER campusflow;
```
</details>

`docker compose up --build` runs the database and the API together, without Node.js on your machine.

### Demo accounts

`npm run seed` creates these. The password is always `campusflow123`.

| Email | Who |
|---|---|
| `harshil@example.com` | Student with one confirmed seat and one waitlist place |
| `meera@example.com` | Student who holds the only seat of the Docker workshop |
| `aiden@example.com` | Owner of Demo Developers Club |
| `volunteer@example.com` | Check-in volunteer of the club |
| `admin@example.com` | Platform admin |

### Five-minute tour

In `/docs`, call `POST /auth/login`, copy the `accessToken`, press **Authorize** and paste it.

1. As **Harshil**: `GET /events?category=workshop`, then `GET /me/registrations`. He is number 1 on the waitlist for the Docker workshop.
2. As **Meera**: `DELETE /events/{eventId}/registration` for the Docker workshop.
3. As **Harshil** again: `GET /me/notifications`. The free seat went to him automatically.
4. As **Aiden**: `GET /me/organizations`, then `GET /organizations/{organizationId}/events` to see the dashboard with a draft.
5. Still as **Aiden**: `GET /events/{eventId}/registrations` and `GET /events/{eventId}/stats`.

## Tests

```bash
npm test
```

The suite uses the separate database in `TEST_DATABASE_URL` and **empties it**. It refuses to start if the name of that database does not end in `_test`. The most important tests are in `tests/registrations.test.ts` under "simultaneous requests".

## Environment variables

| Name | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | yes | | PostgreSQL connection string |
| `JWT_SECRET` | yes | | Signs access tokens, at least 32 characters |
| `PORT` | | `3000` | Port to listen on |
| `NODE_ENV` | | `development` | `development`, `test` or `production` |
| `LOG_LEVEL` | | `info` | `silent`, `error`, `warn`, `info`, `debug`... |
| `JWT_EXPIRES_IN_SECONDS` | | `86400` | How long a login lasts |
| `ALLOWED_EMAIL_DOMAINS` | | empty (all) | e.g. `vitstudent.ac.in,vit.ac.in` |
| `CORS_ORIGINS` | | empty (none) | Websites that may call the API from a browser |
| `TRUST_PROXY_HOPS` | | `0` | Number of reverse proxies in front of the app |
| `LOGIN_ATTEMPT_LIMIT` | | `10` | Failed logins per email and IP per 15 minutes |
| `AUTH_IP_LIMIT` | | `300` | `/auth` requests per IP per 15 minutes |
| `BCRYPT_ROUNDS` | | `10` | Cost of password hashing |
| `TEST_DATABASE_URL` | | local `campusflow_test` | Database for the tests |

The app checks these at start-up and stops with a clear message if one is wrong.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start with automatic reload |
| `npm run build`, then `npm start` | Compile and run as in production |
| `npm run migrate` | Apply new files from `migrations/` |
| `npm run seed` | Add demo data (refused in production) |
| `npm run make-admin -- <email>` | Turn an existing account into an admin |
| `npm test`, `npm run typecheck` | Automated checks |

## Deployment

The `Dockerfile` applies migrations and then starts the API, so it fits any container host. For [Render](https://render.com), `render.yaml` describes the API and its database: choose **New > Blueprint** and select this repository.

The first admin is created from your own computer, because that requires database access on purpose. Sign up through the API first, then:

```bash
DATABASE_URL="<external database URL>?ssl=true" npm run make-admin -- you@vit.ac.in
```

## Where to start reading the code

1. `migrations/001_initial_schema.sql`: the data and the rules that can never be broken
2. `src/app.ts`: how a request travels through the app
3. `src/modules/registrations/service.ts` and `seats.ts`: registering, waitlist, check-in
4. `src/modules/events/service.ts`: the life of an event
