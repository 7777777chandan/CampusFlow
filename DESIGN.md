# CampusFlow: design

## 1. The problem and the people

It is the week before a big technical event, and announcements are spread over many WhatsApp groups.

| Who | Problem today | What CampusFlow does |
|---|---|---|
| **Harshil**, student | Workshops are announced in groups he may not be in | One feed of upcoming events with search and filters |
| | Interesting posters scroll away | Saved events |
| | He never knows if the form went through or the event is full | An instant answer: confirmed, or waitlisted with a position |
| | A venue change is lost in chat | Notifications for changes, cancellations and announcements |
| **Aiden**, organizer | Half-ready events get announced too early | Drafts that only the club sees, and an explicit publish step |
| | Google Forms accept 90 people for 60 seats | Enforced capacity and an automatic waitlist |
| | Different forms for extra details | Sign-up questions on the event |
| | Several spreadsheets to merge | One participant list with search, statistics and a CSV export |
| **Volunteer** at the door | Ticking names on paper | Ticket check-in, without access to anything else |
| **Admin** | Anyone can pose as a well-known chapter | Clubs must be verified before they publish |

## 2. Architecture

One application and one database.

```
HTTP request
   |
 app.ts            request id, logging, security headers, JSON parsing
   |
 routes.ts         HTTP only: read input, call ONE service function, send result
   |                 - middleware/auth.ts   who is calling?
   |                 - schemas.ts (Zod)     is the input well-formed?
 service.ts        all rules: permissions, state changes, transactions, SQL
   |
 PostgreSQL        constraints, row locks, search
```

Code is grouped by feature (`modules/events`, `modules/registrations`...), so everything about one topic is in one place. Services throw an `AppError`, and one error handler turns it into a response.

**Why not microservices, Redis or a queue?** A campus has thousands of users, not millions. Registering must update seats, waitlist and notifications together. In one database that is one transaction; across services it would be a hard distributed problem.

## 3. Database

```mermaid
erDiagram
  users ||--o{ organization_members : "is member"
  organizations ||--|{ organization_members : has
  organizations ||--o{ events : runs
  events ||--o{ event_questions : asks
  users ||--o{ saved_events : saves
  events ||--o{ saved_events : "saved by"
  users ||--o{ registrations : makes
  events ||--o{ registrations : receives
  registrations ||--o{ registration_answers : contains
  event_questions ||--o{ registration_answers : "answered by"
  users ||--o{ notifications : receives
  events ||--o{ notifications : about
```

A rule that must never be broken is a database constraint, so a bug in the code cannot store bad data:

| Rule | Enforced by |
|---|---|
| One account per email, one club per name (ignoring case) | `UNIQUE` on lower-case values |
| One registration per student and event | `UNIQUE (event_id, user_id)` |
| A visible event has a venue and times | `CHECK events_complete_when_public` |
| An event ends after it starts | `CHECK events_time_order` |
| Only confirmed participants can be checked in | `CHECK` on `registrations` |
| A status is one of the known values | `ENUM` types |

Two rules span several rows, so no simple constraint can express them. They are protected by row locks instead: "confirmed seats never exceed capacity" and "a club always has an owner".

**Indexes** follow the actual queries. The main feed uses a partial index that contains only published events, sorted by start time. Search uses a GIN index. Seat counting uses `(event_id, status, queue_no)`.

**Migrations** are numbered SQL files. A small runner (`src/migrations.ts`) applies the new ones in one transaction.

### Life of an event and a registration

```
draft --publish--> published --cancel--> cancelled      (a draft can also be deleted)

              seat free                        cancel
(nothing) ------------------> confirmed ------------------> cancelled
    |                             ^                             |
    | event full                  | a seat opens up             | register again:
    +--------> waitlisted --------+                             | back of the line
```

"Finished" is not a status. It follows from `ends_at`, so no background job has to update it.

## 4. API

Base path `/api/v1`. The full reference is at `/docs` (Swagger UI) and `/openapi.json`.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register`, `POST /auth/login` |
| Discover | `GET /events` (`q`, `category`, `tag`, `organizationId`, `from`, `to`, `hasSeats`), `GET /events/:id` |
| Save | `PUT` and `DELETE /events/:id/save`, `GET /me/saved-events` |
| Register | `POST` and `DELETE /events/:id/registration`, `GET /me/registrations` |
| Notifications | `GET /me/notifications`, `POST /me/notifications/:id/read` |
| Clubs | `POST /organizations`, `GET /organizations/:id`, `GET`, `PUT` and `DELETE .../members`, `GET /me/organizations` |
| Manage events | `GET` and `POST /organizations/:id/events`, `PATCH` and `DELETE /events/:id`, `POST .../publish`, `.../cancel`, `.../announcements` |
| Participants | `GET .../registrations`, `GET .../registrations.csv`, `DELETE .../registrations/:ticketId`, `GET .../stats`, `POST` and `DELETE .../check-ins` |
| Admin | `GET /admin/organizations/unverified`, `POST /admin/organizations/:id/verify` |

Conventions:

- **Errors** always look like `{"error": {"code", "message", "details"}}`. Clients check the `code`, because the text may change.
- **Status codes**: 400 invalid input, 401 not logged in, 403 not allowed, 404 does not exist (or you may not know that it does), 409 valid request but not in the current state.
- **Lists** return `{items, nextCursor}`.
- **Times** must be sent with an offset, such as `+05:30`, and are returned in UTC.

## 5. Permissions

"Organizer" is a role **within a club**, not a type of account. Aiden runs one club and is an ordinary participant elsewhere, with a single account.

| Action | Volunteer | Organizer | Owner |
|---|:-:|:-:|:-:|
| See drafts, participants and statistics; check people in | yes | yes | yes |
| Create, edit, publish, cancel events; announce | | yes | yes |
| Remove participants, export CSV, undo a check-in | | yes | yes |
| Manage members | | | yes |

Someone outside the club gets **404** for a draft, because 403 would confirm that it exists.

## 6. Key decisions

**Preventing overbooking.** If two people request the last seat together, a simple "count, then insert" gives it to both. Every operation that affects seats first locks the event's row (`SELECT ... FOR UPDATE`). Requests for the same event then run one after another, and other events are not affected. The tests send 20 requests at once for 3 seats. With the lock removed, 10 people were confirmed and the test failed, so it really checks this.
*Alternatives:* a stored counter is faster but can drift from the real registrations. `SERIALIZABLE` transactions would need retry logic.

**Waitlist.** When a seat opens (cancellation, removal, higher capacity), the next person gets it in the same transaction. Order comes from a sequence number instead of a timestamp, which could be equal for two people. Someone who cancels and returns goes to the end.
*Trade-off:* people are promoted without being asked. Offering a seat for a limited time would need a scheduler; the notification lets them cancel instead.

**Repeating a request is safe.** Mobile networks lose responses and people double-tap. Registering again returns the same ticket, saving twice has no effect, and a second scan reports `alreadyCheckedIn: true`.

**Notifications in the database.** They are written in the same transaction as the change, so an event cannot be cancelled without its participants being told. Email or push can later be sent from this table.

**Respecting participants.** After publishing, capacity cannot go below the number of confirmed people, questions are locked, and a new time or venue notifies everyone.

**Cursor pagination.** With "skip 40 rows", a newly published event would cause duplicates or gaps. "Continue after this row" avoids that and stays fast.

**Documentation that cannot go stale.** Request docs are generated from the schemas that validate requests. Tests check real responses against the documented ones and fail if a route is undocumented.

## 7. Security

- Passwords are hashed with bcrypt. Login takes the same path and gives the same answer whether or not the email exists.
- The user is loaded from the database on every request, so role changes apply immediately. The token contains only the user id.
- Unknown fields are rejected, so sending `"role": "admin"` at sign-up is an error.
- All SQL values are parameters.
- CSV cells starting with `=`, `+`, `-` or `@` are neutralised, because Excel would run them as formulas.
- Failed logins are limited per email **and** IP. A strict limit per IP alone would let one person lock out a whole hostel on shared Wi-Fi.
- Unexpected errors are logged in full, while the client only receives a request id.

## 8. Assumptions

- Events are free. Payments would need their own design.
- Events are public to the campus, and people register individually, not as teams.
- An admin who knows the campus verifies clubs by hand.
- Check-in opens 2 hours before the start. Cancelling is possible until the start.

## 9. Known limits and next steps

- **Emails are not verified.** `ALLOWED_EMAIL_DOMAINS` checks only the ending, so someone could sign up with an address they do not own. A confirmation email is the first thing to add, together with password reset.
- **Logging out does not cancel a token.** It stays valid until it expires (24 hours). Refresh tokens would allow shorter ones.
- **Rate limits are kept in memory.** With several servers, each would count separately; Redis would solve that.
- **Announcements reach only current participants.** Lasting information belongs in the event description.
- Later: reminders before an event, calendar export, clash warnings, team registration, certificates.
