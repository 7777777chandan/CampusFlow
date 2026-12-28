# How AI was used

This backend was built with **Claude Code**, Anthropic's AI coding agent. The AI wrote the code, the tests, the comments and the first version of these documents. This file describes what actually happened, in order.

## The instructions given to the AI

One prompt with the full task description and full freedom over features and technology, plus a request for code comments that make the code easy to understand and explain.

## Step by step

1. **Requirements.** The AI started from the two people in the task, Harshil and Aiden, and listed what each needs. It added needs the task does not mention: waitlists, door check-in, volunteers, and verification of clubs. See DESIGN.md, sections 1 and 8.

2. **Technology and scope.** It chose TypeScript, Express and PostgreSQL with plain SQL, and one application instead of several services. It left out payments, teams, email and calendar export.

3. **Database first.** It wrote the schema before any API code and placed as many rules as possible in constraints. It then ran the migration twice to confirm that repeating it is harmless.

4. **Shared parts, then features.** Configuration, transactions, errors, login and validation came first. After those came clubs, events, registrations with the waitlist, and notifications.

5. **API documentation.** It generated the docs from the validation schemas and wrote a test that fails when a route is undocumented.

6. **Tests.** It wrote 70 tests that use real HTTP requests and a real database, including simultaneous requests. They were written after the features, not before.

7. **A bug found by the tests.** The first run had one failure: events with unlimited seats reported `seatsLeft: 0` instead of `null`. The AI had used `GREATEST(capacity - taken, 0)`, but in PostgreSQL `GREATEST` ignores `NULL`. The query was fixed.

8. **Testing the tests.** The AI removed the row lock that prevents overbooking to see if the tests would notice. All three simultaneous-request tests failed, with 10 people confirmed for 3 seats. The lock was then restored.

9. **Trying the real app.** It compiled the project, loaded the demo data, started the server and called the main endpoints with `curl`.

10. **Documents.** It wrote README.md, DESIGN.md and this file from the finished code.

## Not verified by the AI

- The Docker image was not built, because Docker was not running in the AI's environment. Its install and start commands were run separately, without Docker.
- `render.yaml` has not been used for a real deployment.

## My own contribution

<!-- TODO before submitting: replace this with what you really did, for example
     what you reviewed, tested, changed or decided differently. -->
_To be completed by the author._
