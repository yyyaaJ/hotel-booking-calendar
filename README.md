# Z2 Chic booking calendar

A small static hotel calendar using Firebase Realtime Database. The browser app uses Firebase Email/Password Authentication. Agoda email automation runs separately in `agoda-worker/` with the Firebase Admin SDK.

## Calendar setup

1. Create or open a Firebase project and enable **Authentication → Email/Password** and **Realtime Database**.
2. Create staff accounts in Firebase Console. This app intentionally has no public sign-up form.
3. Publish `database.rules.json` as the Realtime Database rules. Signed-in staff can read/write bookings and holidays; worker logs and its index stay private to the Admin SDK.
4. Serve `index.html` from a local web server or static hosting (for example, Firebase Hosting). Paste the web app config and database URL into the first screen. The config is stored in that browser's local storage.
5. Sign in using a staff account. The calendar data listeners start only after Firebase confirms a signed-in user.

## Agoda email automation

The worker polls the mailbox for Agoda booking messages, verifies the sender and (by default) DKIM, and only processes booking confirmations, amendments, and cancellations. Other trusted Agoda messages, such as commercial invoices, are marked ignored so they are not retried. Booking events are assigned a free room and update `/bookings` transactionally. The calendar is already subscribed to that same `/bookings` path, so worker writes appear live as orange Agoda reservations without refreshing the page. The worker uses Firebase Admin credentials; keep its service-account file and `.env` private and never commit either one.

1. Install Node.js 20.6+ and dependencies: `cd agoda-worker; npm install`.
2. Create a Firebase service account key and save it as `agoda-worker/serviceAccount.json`. Its `project_id` must match the calendar's Firebase `projectId`. The Admin SDK bypasses Realtime Database rules.
3. Copy `.env.example` to `.env`. Set `FIREBASE_DATABASE_URL` to the exact same Realtime Database URL used in the calendar config, then set mailbox credentials. For Gmail, use an app password and enable IMAP.
4. Review `config.js`: room inventory, room ordering, prices, room-type aliases, and email labels must match the property and actual Agoda emails. Room numbers should match the calendar's `ROOM_MAP` exactly.
5. Start with `npm run parse -- path/to/sample.eml` to inspect a saved Agoda email without touching Firebase. Run `npm run once` for one mailbox pass; `npm start` polls continuously.

The worker creates `pending_review` bookings when no matching room is available or an Agoda modification cannot safely move a room. The calendar shows an **Agoda ต้องตรวจสอบ** button for these records; open it, select a valid room, verify the dates, and save. Editing a worker-created booking preserves its Agoda booking ID so later email changes/cancellations still update the same reservation. Agoda cancellations are retained in Firebase with `status: "cancelled"` and are hidden from the calendar and exports.

## GitHub deployment

The calendar is served by GitHub Pages. The Node worker runs separately in the `Agoda booking sync` GitHub Actions workflow every five minutes; Actions can delay scheduled runs, so this is not a real-time guarantee. The worker source is public, while credentials must be added as repository Actions secrets and must not be committed:

- `FIREBASE_DATABASE_URL`
- `FIREBASE_SERVICE_ACCOUNT_JSON` — the full JSON contents of the Firebase service-account key
- `IMAP_USER`
- `IMAP_PASS` — the Gmail app password

Add them in the repository's **Settings → Secrets and variables → Actions → New repository secret**. The workflow safely skips until all four exist. Compare the `Firebase database host` line in an Actions run with the host shown by hovering the calendar's sync indicator; they must match so the worker and calendar read the same bookings. A workflow run should also appear in Actions; no runs means GitHub has not executed the worker. For Gmail, the workflow uses `imap.gmail.com` and `INBOX`; edit `.github/workflows/agoda-email-worker.yml` if the mailbox provider or folder differs. Standard GitHub-hosted runners are free for public repositories; scheduled workflows may be delayed and are disabled after 60 days without repository activity.
