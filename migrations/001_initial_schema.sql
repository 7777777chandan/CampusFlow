-- CampusFlow initial schema.
--
-- Guiding idea: a rule that must NEVER be broken lives here as a constraint,
-- so that a bug in the API code cannot store bad data.

-- Fixed sets of values are enums, so a typo such as 'publised' is impossible.
CREATE TYPE platform_role       AS ENUM ('student', 'admin');
CREATE TYPE member_role         AS ENUM ('owner', 'organizer', 'volunteer');
CREATE TYPE event_status        AS ENUM ('draft', 'published', 'cancelled');
CREATE TYPE event_category      AS ENUM ('workshop', 'hackathon', 'talk', 'competition', 'cultural', 'sports', 'meetup', 'other');
CREATE TYPE question_type       AS ENUM ('text', 'single_choice');
CREATE TYPE registration_status AS ENUM ('confirmed', 'waitlisted', 'cancelled');
CREATE TYPE notification_type   AS ENUM ('waitlist_promoted', 'registration_removed', 'event_updated', 'event_cancelled', 'announcement');

-- ---------------------------------------------------------------- users ----
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  -- Always stored lower-case, so A@vit.ac.in and a@vit.ac.in are one account.
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  -- Being an "organizer" is NOT a platform role: it is a membership in an
  -- organization (see organization_members). The same person can run one club
  -- and be an ordinary participant everywhere else.
  role          platform_role NOT NULL DEFAULT 'student',
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- -------------------------------------------------------- organizations ----
CREATE TABLE organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_by  uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  -- NULL = not verified yet. An unverified club can prepare drafts but cannot
  -- publish, which stops someone impersonating a well-known chapter.
  verified_at timestamptz,
  verified_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((verified_at IS NULL) = (verified_by IS NULL))
);
-- "GDSC" and "gdsc" are the same club name.
CREATE UNIQUE INDEX organizations_name_key ON organizations (lower(name));
CREATE INDEX organizations_unverified_idx ON organizations (created_at) WHERE verified_at IS NULL;

CREATE TABLE organization_members (
  organization_id uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role            member_role NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX organization_members_user_idx ON organization_members (user_id);

-- --------------------------------------------------------------- events ----
CREATE TABLE events (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        uuid NOT NULL REFERENCES organizations (id) ON DELETE RESTRICT,
  created_by             uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  title                  text NOT NULL,
  description            text NOT NULL DEFAULT '',
  category               event_category NOT NULL,
  tags                   text[] NOT NULL DEFAULT '{}',
  -- These may be NULL while drafting; the CHECK below demands them later.
  venue                  text,
  starts_at              timestamptz,
  ends_at                timestamptz,
  -- NULL = registration stays open until the event starts.
  registration_closes_at timestamptz,
  -- NULL = unlimited seats.
  capacity               integer CHECK (capacity > 0),
  status                 event_status NOT NULL DEFAULT 'draft',
  cancellation_reason    text,
  published_at           timestamptz,
  -- Rounded to milliseconds because that is all a JavaScript Date can hold, and
  -- this value makes a round trip through the API as a pagination cursor.
  created_at             timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  -- Kept up to date by Postgres itself. Title matches rank above description.
  search_vector          tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', title), 'A') ||
    setweight(to_tsvector('english', description), 'B')
  ) STORED,

  CONSTRAINT events_time_order    CHECK (ends_at > starts_at),
  CONSTRAINT events_closing_order CHECK (registration_closes_at <= starts_at),
  -- A draft may be incomplete; anything students can see may not.
  CONSTRAINT events_complete_when_public CHECK (
    status = 'draft'
    OR (venue IS NOT NULL AND starts_at IS NOT NULL AND ends_at IS NOT NULL AND published_at IS NOT NULL)
  )
);
-- Serves the main screen: published events, soonest first. (id breaks ties.)
CREATE INDEX events_discovery_idx    ON events (starts_at, id) WHERE status = 'published';
CREATE INDEX events_organization_idx ON events (organization_id, created_at DESC, id DESC);
CREATE INDEX events_search_idx       ON events USING gin (search_vector);
CREATE INDEX events_tags_idx         ON events USING gin (tags);

-- Extra sign-up questions, e.g. "T-shirt size?". This replaces Google Forms.
CREATE TABLE event_questions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  position    integer NOT NULL,
  label       text NOT NULL,
  type        question_type NOT NULL,
  options     text[] NOT NULL DEFAULT '{}',
  is_required boolean NOT NULL DEFAULT false,
  UNIQUE (event_id, position),
  -- Choices exist exactly when the question is multiple-choice.
  CHECK ((type = 'single_choice') = (cardinality(options) > 0))
);

CREATE TABLE saved_events (
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The composite key is what makes "save" safe to repeat.
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX saved_events_event_idx ON saved_events (event_id);

-- -------------------------------------------------------- registrations ----
-- Order in which people joined. A sequence is unambiguous even when two people
-- register in the same millisecond, which a timestamp is not.
CREATE SEQUENCE registration_queue_seq;

CREATE TABLE registrations (
  -- Random UUID: it doubles as the ticket (QR code) shown at the door,
  -- so it must not be guessable.
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      uuid NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  status        registration_status NOT NULL,
  queue_no      bigint NOT NULL UNIQUE DEFAULT nextval('registration_queue_seq'),
  registered_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at  timestamptz,
  checked_in_at timestamptz,
  checked_in_by uuid REFERENCES users (id) ON DELETE RESTRICT,

  -- One row per person per event. Cancelling and coming back reuses the row.
  UNIQUE (event_id, user_id),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK (checked_in_at IS NULL OR status = 'confirmed'),
  CHECK ((checked_in_at IS NULL) = (checked_in_by IS NULL))
);
-- Used for counting seats, listing participants and finding the next in line.
CREATE INDEX registrations_event_status_idx ON registrations (event_id, status, queue_no);
CREATE INDEX registrations_user_idx         ON registrations (user_id, queue_no DESC);

CREATE TABLE registration_answers (
  registration_id uuid NOT NULL REFERENCES registrations (id) ON DELETE CASCADE,
  question_id     uuid NOT NULL REFERENCES event_questions (id) ON DELETE RESTRICT,
  answer          text NOT NULL,
  PRIMARY KEY (registration_id, question_id)
);
CREATE INDEX registration_answers_question_idx ON registration_answers (question_id);

-- -------------------------------------------------------- notifications ----
-- In-app inbox. It replaces "did you see the message in the group?".
CREATE TABLE notifications (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_id   uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  type       notification_type NOT NULL,
  message    text NOT NULL,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx  ON notifications (user_id, id DESC);
CREATE INDEX notifications_event_idx ON notifications (event_id);
