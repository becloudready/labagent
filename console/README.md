# labagent console

A web console for hands-on labs: learners open their labs, instructors run cohorts, admins see cost and activity. It runs on one machine,
next to the `labagent` CLI it drives. `labagent` is the only code that touches a cloud.
Next.js 16 (App Router, TypeScript), SQLite for state, files on disk for job logs.

## Run it on one machine

You need Docker with Compose and Python 3. If the labagent CLI already works on this machine, there is nothing to configure. From this directory:

```bash
./labagent-console up          # builds the image (console + labagent from this commit + OpenTofu + Databricks CLI), copies the CLI's keys, starts it
./labagent-console password    # the admin password made on first start
```

Open http://localhost:3000 and sign in as `admin@labagent.test` with that password.

**What it takes from the CLI.** Only files under `~/.labagent`, and only these: `credentials` (the `[shadeform]`, `[lambda]`, ... keys),
`keys/labagent_ed25519` and `.pub` (the launch key from `labagent compute ssh-key-add`), and `keys/lambda_api_key`, `keys/runpod_api_key`,
`keys/nebius_iam_token`, `keys/nebius_project_id`, `keys/nebius_service_account.json` (`docker/import-cli.py`). Nothing else in `~/.labagent`
(other keys you keep there stay out), nothing from `~/.aws` or other folders, and nothing from your shell. They are copied into the volume at
0600 on every `up`, so rerun `up` after changing a key; a file you delete is removed from the console too.

`labagent.env` is optional (`cp labagent.env.example labagent.env`): admin emails, `PUBLIC_URL`, GPU limits, email, and anything the CLI keeps
outside `~/.labagent`, such as the allow-lists (`LABAGENT_ALLOWED_ACCOUNTS`) and AWS or Databricks keys. Everything lives in one Docker volume (`labagent-data`): the database, job logs, labagent's state, and the keys
the console made on first start (`/data/keys`: session key, the key pair that encrypts stored logins, the admin password).

| Command | What it does |
|---|---|
| `./labagent-console up` | build, copy the CLI's keys from `~/.labagent`, start (`labagent.env` optional) |
| `./labagent-console down` | **destroy every lab the console started**, wait until the clouds confirm, then stop. Use this, not `docker compose down`: deleting the machine or volume first leaves rented machines billing with nothing left that knows about them |
| `./labagent-console backup DIR` | copy the database (SQLite online backup), keys and labagent state to `DIR` as a tar file |
| `./labagent-console logs` | follow the server log |

`down` refuses new launches, cancels launches that have not started, queues a destroy for every machine, and retries a failing destroy up to 3 times.
If one still fails (a missing key, a quota) it lists the lab and the reason and leaves the console running, so nothing is lost.

**Reaching it from elsewhere.** The port is bound to `127.0.0.1` only. For a public machine, put HTTPS in front: either
`PUBLIC_HOST=labs.example.com docker compose --profile https up -d` (Caddy with automatic certificates; the DNS name must point at the machine and
ports 80 and 443 must be open), or a Cloudflare Tunnel to `localhost:3000`. Set `PUBLIC_URL` to the `https://` address: redirects and links in
emails are built from it, never from the request's Host header, and the session cookie is then HTTPS-only.

**Clouds.** GPU clouds (Shadeform, Lambda, RunPod, Nebius) work as soon as `labagent compute clouds` shows their key on this machine, and the
launch key exists (`labagent compute ssh-key-add --cloud all --name labagent`). AWS and Databricks labs read `~/.aws` and `~/.databrickscfg` in the
CLI, which the console does not copy: put those keys and the allow-lists (`LABAGENT_ALLOWED_ACCOUNTS` and so on) in `labagent.env`; labagent
refuses an account that is not listed. On EC2, prefer an instance role to access keys. Set `GPU_MAX_HOURS` and `GPU_PRICE_CAPS_JSON` before anyone
else can launch. Azure labs need the `az` CLI, which the image does not include.

## Develop

```bash
cp .env.example .env.local     # JWT_SECRET (32+ chars), DEV_LOGIN_EMAIL (turns on the two test accounts at /login)
npm install
PATH=../.venv/bin:$PATH npm run seed:labs     # the lab list from `labagent instance kinds --json`, into .data/console.sqlite
npm run seed:users             # two test accounts: superadmin@labagent.test and student@labagent.test (student is in a "Demo cohort")
npm run seed:demo              # optional: fictional, finished history so the Overview has something to show
npm run dev                    # http://localhost:3000/login, use the dev sign-in buttons
npm test
```

`next dev` does not run jobs unless you set `CONSOLE_DATA_DIR` (then it starts the worker and the sweep, as the container does, with
`LABAGENT_BIN` pointing at your labagent). The test sign-in (`/api/dev-login`) answers only outside production and only on localhost.

## Data model

Schema: `migrations/*.sql`, applied in order at every start (idempotent). Tables: `users`, `labs`, `cohorts`, `enrollments`, `instances`, `credentials`,
`jobs`, `events`, plus people, departments and GPU slots. Types: `lib/types.ts`. Money is integer cents; timestamps are ISO 8601 UTC.

- Labs are never edited by hand: at start the console runs `labagent instance kinds --json` and upserts the result (a lab's slug is the kind's `store`, e.g. `gpu-notebooks`). Labs that leave the catalog are marked
  `retired`, not deleted.
- `credentials` holds ciphertext only. `jobs.result` is stored with secrets removed.
- A unique index on `jobs.dedupe_key` (open jobs only) makes queueing idempotent, which the sweep and shutdown rely on.
- `events` is append-only. `recordEvent` removes values under keys like `password`, `token` or `ciphertext` before writing.

## How a job runs

```
console API ──creates job (queued) ──▶ submitted ──▶ worker (same process, one job at a time)
                                                       │ writes job.json (0600, in a 0700 directory)
                                                       │ runs: labagent instance create --job job.json --output result.json (or delete)
console applies the result ◀───────────────────────────┘ envelope + log (scrubbed), job files removed
```

- The jobs table is the queue, so a restart loses nothing. At start, a destroy that was running is queued again (labagent's destroy is idempotent and
  its state is on disk); any other interrupted job is failed, and a failed GPU launch queues its own destroy.
- One job at a time: two launches never run against the same cloud account at once. A job that runs past `LABAGENT_JOB_TIMEOUT_MIN` (90) is stopped,
  with everything it started.
- labagent gets only what it needs from the environment: cloud logins (`AWS_*`, `SHADEFORM_*`, `NEBIUS_*`, `DATABRICKS_*`, ...) and `LABAGENT_*`.
  The console's own secrets (session key, the private key, the admin password, mail and Turnstile keys) are never passed (`lib/worker/env.ts`).
- Passwords: labagent seals them to `CREDENTIALS_PUBLIC_KEY`. The console stores ciphertext in `credentials`, decrypts on
  `POST /api/credentials/:id/reveal` for the learner it belongs to or the instructor of the cohort (not admins), and logs every reveal.
- Console launches always set `show_passwords=no`, and logs are scrubbed before they are stored.
- The sweep (`lib/cron/cleanup.ts`) runs every 10 minutes in the same process.

## People, departments and personas

Five personas, three permission roles. The sign-in cookie decides the role; the console never sets it.

| Role | Console role | Lands on | Can |
|---|---|---|---|
| `super_admin`, `training_admin` | admin | `/instructor/cohorts` nav, People, Departments, Jobs, Activity | everything except reading passwords; edits the directory |
| `trainer` | instructor | Cohorts | own cohorts, people in them and their direct reports |
| `manager` | learner + team view | `/manager/team` | read-only list of direct reports and their running labs; launches their own labs |
| `learner` | learner | My cohorts | every cohort they are enrolled in with the labs of each that the trainer has started (a lab that has not been started is not shown), and for each running lab how to sign in (an address, a JupyterLab link, or an IP and user); nothing to launch or manage |

A cohort is a row in `cohorts`, and the UI says "cohort" too (it said "class section" before). It can carry a description and a department.
A cohort can have **several labs**, each on its own platform (`cohort_labs`, migration `0005_class_labs.sql`; `cohorts.lab_slug` and `cohorts.platform` stay as the first lab, and a cohort with no `cohort_labs` rows has just that one). A learner can start each lab of their cohort once; the cohort page has a section per lab with its own launch button.
**Learners can be added and removed after the cohort exists**: the cohort page has a Learners panel (paste emails, or upload a CSV or an Excel `.xlsx` file; `POST /api/cohorts/:id/learners` with `{ "learners": "a@x.test, b@x.test" }`, `DELETE /api/cohorts/:id/learners/:enrollmentId`). Emails already in the cohort are skipped; a cohort that has ended takes nobody new; the cohort holds up to 500 learners. Removing someone is refused while a lab of theirs is not destroyed, including a sign-in they hold on a shared box or a GPU session, so nobody keeps access the instructor thinks is closed; their destroyed labs stay in the cohort history and spend. A learner added after a launch has no lab in it yet: "Launch all" starts the per-learner labs for exactly the people who have none, and a GPU session needs a new start (one session per cohort, so destroy the old one first).
Tables (`migrations/0002_people.sql`): `departments`, and `people` keyed by email (name, department, manager email, job title, status). `people` can be filled before
anyone signs in and joins to `users` by email once they do. Admins add people one by one, or use **Add from list** at `/people`: paste cells from Excel, or upload a CSV or an Excel `.xlsx` file (first sheet). With a heading row the columns can come in any order and spelling (Email, First name or Given name, Last name or Surname, Department, Manager or Reports to, Job title or Position, Employee ID); without one the order is `email, first, last, department, manager email, title`. Up to 500 people per import.

**Assign people to a cohort from the People page**: admins and trainers tick people (or the header box for everyone shown, for example after filtering by department), choose **Add to cohort**, and pick one of their open cohorts. It uses the same API and rules as the cohort page. Inactive people cannot be ticked.

**Excel and CSV files are read in the browser** (`lib/spreadsheet.ts`, with `read-excel-file`, loaded only when someone picks a `.xlsx`): the file is not uploaded, only the text the person reviews and sends. Old `.xls` files are refused with a hint to save as `.xlsx` or `.csv`. For cohort lists only the email addresses are kept, from any column. Test fixtures in `tests/fixtures` were made with ExcelJS.
Demo data: `npm run seed:people` (made-up people on the `.test` domain) or `npm run seed:sql` for SQL to apply with `npm run db:apply`.

## Screens


| Who | Screen | What it does |
|---|---|---|
| Learner | `/learner/labs` | One card per lab with how to sign in: the web address (JupyterLab link, Databricks workspace, IDE) with Open and Show password, or the IP address, user and `ssh` command for a machine lab (`instances.ip`, `ssh_user`, migration `0006_access.sql`). `/learner/catalog` sends learners here; trainers and admins still use the catalog |
| Learner | `/learner/labs` | Status, link, time left, show password, extend, destroy, last job log |
| Instructor | `/instructor/cohorts`, `/new` | Cohort list and create form (tick the labs and pick a platform for each, dates, budget cap, hours cap, learners by paste, CSV or Excel) |
| Instructor | `/instructor/cohorts/:id` | Learners panel (add by paste, CSV or Excel; tick several and **Remove selected**, whether or not a GPU is running), **Instructions for students** (what they read on their cohort card), then one section per lab: learner table, launch all (that lab), destroy selected, reset password; **Offboard** ends the cohort and destroys its running labs, the shared GPU machine included |
| Instructor | `/instructor/gpu` | **GPU labs**: one prefilled form (card, machine size, memory per learner, location, learners, hours) and the list of GPU sessions with each learner's link |
| Instructor | `/instructor/gpu/:id` | **Slots** of one GPU session: who holds which JupyterLab, who opened it, give a slot to a waiting learner, take one back, give every waiting learner a slot |
| Instructor | `/instructor/cost` | Estimated spend against each cohort's cap |
| Admin | `/admin/overview` | **Overview** (the admin landing page): estimated spend with a split by cloud, GPU sessions running, learner slots, cohorts running, spend and launches per day, slot and job outcome bars, cohort budgets against their caps, recent activity. 7, 14 or 30 days. Every chart has a table view |
| Admin | `/admin/jobs`, `/admin/jobs/:id` | Filterable job list, result envelope viewer, log download |
| Admin | `/admin/activity` | Audit log with filters |

Rules worth knowing:

- **Time left vs hard cap.** The lab is launched with a hard cap (`hours`, from the cohort) that labagent sets in the cloud. The console starts it with a shorter
  session (`DEFAULT_SESSION_HOURS`, 2) and **Extend** moves the console's expiry up to the cap. Nothing can extend past the cap.
- **Paid platforms need a cohort.** A learner outside a cohort can only start free platforms (rate 0). A cohort has a budget cap in estimated dollars, checked on every launch and extend.
- **Reset password** destroys the lab (keeping the learner's files) and starts it again, because web IDE passwords are set at launch. **Offboard** destroys every lab in the cohort and closes it.
- **Shared EC2 cohorts** get one instance for everyone; each learner has their own URL and password.
- Labs are not listed by hand: change a pack in labagent; the console reloads the catalog at every start.
- Cost numbers are estimates from `lib/cost.ts` (override with `COST_RATES_JSON`). labagent does not return prices.

### GPU labs

An instructor picks a card (H100 or RTX 5090), the memory each learner gets, a location (anywhere, Europe, North America, Asia Pacific), the number of learners and the hours,
a cloud provider and presses Launch. The cloud is **Cheapest (automatic)** by default: labagent (`cloud=auto` in the `gpu-notebooks` pack) asks every cloud that has a key on the console's machine
(Shadeform, Lambda, Nebius), skips one with no machine of that card, no capacity, nothing under the price ceiling, or without the shared SSH key in its account, and rents the cheapest
machine left (`location` and `max_price` apply to all of them). An admin can also pin one cloud. The datacentre company behind a Shadeform offer is never shown. The session row shows the
cloud, where it ended up and what it costs. The console stores the cloud on the instance (`auto` until the launch says which one it took) and passes it to destroy, so a Nebius machine is
never sent to Shadeform; with `auto` and nothing recorded, destroy finds the machine by name in whichever cloud has it. Lambda and Nebius have no cloud-side auto-delete (the console's cron
enforces `expires_at`). The keys come from `labagent.env`. The presets live in `lib/gpu.ts`; the browser can only pick one of them.

- **Machine size.** The form's **Machine size** is how many GPUs one machine has: 1, 2, 4 or 8 (8 is a full HGX machine). Slots are per card: an H100 split into 10 GB slices gives 7 per GPU, so 8 GPUs give 56, enough for a cohort of 50 (the form picks the smallest machine that fits the cohort). Instructors may rent up to `GPU_MAX_GPUS_INSTRUCTOR` GPUs (default 2); admins up to 8. The price ceiling is per GPU-hour, so an 8-GPU session is capped at 8 times it, and the form shows the most it can cost. The pack already accepts the machine shape (`instance_type=H100x8`) on every cloud.
- **Slots.** A GPU session is a pool of slots, one JupyterLab and one token each. A session started for a cohort starts every slot: the learners who are enrolled take the first ones, the rest stay free. **Slots** (the link on a running session) gives a free slot to a learner who joined later, takes one back, or gives every waiting learner one; the learner sees their address and Open button under My cohorts as soon as they hold one. A slot someone opened is **retired**, not reused, when it is taken back (the token still works on the machine until it is destroyed, so another learner must never get it); a slot nobody opened goes back to the pool. "Opened" is read from the audit log: the learner fetching their login (`credential.reveal`, with the row id under `login_id`, because the log scrubs any key named `credential`).
- **Removing people never touches the machine.** In the cohort's learner panel, select any number of learners and **Remove selected**: their slots are withdrawn and the GPU machine keeps running; destroy it from this page when you choose, which is what stops the cost. A learner with a lab of their own running stays listed until that lab is destroyed.
- **Who.** Instructors and admins only, never learners: a GPU machine costs real money and there is no cohort budget cap to protect. Each person may have `GPU_MAX_LIVE_PER_USER` sessions (default 2) at once.
- **How long and how much.** The hours chosen are also the cloud's own deletion time (`GPU_MAX_HOURS`, default 8, at most 24), so a stuck console cannot leave a machine running. A session cannot be extended or reset: start a new one.
  Each card has a price ceiling per hour (`GPU_PRICE_CAPS_JSON`, defaults h100 5, rtx5090 1.5): dearer offers are ignored, and the form shows the most a session can cost. After launch the real rate replaces that figure.
- **Learner links.** Every learner has their own JupyterLab with their own token; the token in the link is the login. **Learner links** shows them all once, to the person who started the session only (an admin can destroy a session but cannot read its logins),
  and each token is read through the same audited path as a single password. Nothing is in the job log: console launches set `show_passwords=no` and no shared shell account (`login_user` empty).
- **A cohort can include it, but it starts from this page.** `gpu-notebooks` is hidden from the learner catalog and refused for solo launches, extend and reset, and "launch all" on a cohort skips it. Pick **Start for** a cohort on this page (or use the button in the cohort's GPU section) and the session gets one lab per enrolled learner, in order, with the learners' own cohort budget and hour cap applied. Each learner finds their own lab under **My cohorts** (the **Open** button fetches their token and opens `<link>?token=...`); a learner who signs in after the launch still gets theirs, because the login is filed under their enrollment. A learner enrolled after the launch holds no slot until the trainer gives them one on the Slots page. One GPU session per cohort at a time.
- **A session started with "No cohort" can be given to one later.** Students cannot see a session that has no cohort. On this page, **Give to a cohort** on a running session hands one of its logins to each learner of the cohort (`POST /api/gpu/:id/class`); the machine is not touched. It is refused when the cohort has more learners than the session has logins, already has a GPU session, allows fewer hours, or is over budget.
- **Sign out** is in the sidebar and the header of every page.

- **Its own SSH key, shown to admins.** GPU machines are logged in to with one key made only for GPU labs, never the cloud account's default key and never a personal one. It is **one key for every cloud**: nothing has to be entered here, because labagent finds it in each cloud account by the fingerprint of the private file on the console's machine. An admin can still pin a key by id (the **SSH key** panel at the bottom of the GPU page, or `GPU_SSH_KEY_ID`), which only makes sense with one cloud since ids differ per cloud. The panel shows which key is in use and what the last launch reported: the key's name and fingerprint, and whether the private file on the console's machine matched it. Only ids, names and fingerprints of the public key are ever here.
  labagent looks the key up and compares it with the private file before it rents anything, so a missing or wrong key fails in seconds and costs nothing.
- **A failed launch never keeps billing.** labagent deletes the machine it rented when any step fails, and says so in its result; the session then reads "The GPU was deleted. Nothing is billing." If labagent did not confirm that (it was killed, or the delete itself failed), the console queues its own destroy straight away, and the sweep does not wait its usual 30 minutes for GPU sessions.

Set up once: make the key with `labagent compute ssh-key-add --cloud all --name labagent` (one key file; its public half goes to every cloud that has an
API key); `./labagent-console up` copies it from `~/.labagent/keys`. There is no key id to copy.
Jobs run one at a time and a GPU launch takes 10 to 20 minutes, so other lab jobs wait behind it.

## Safety

- **Permissions are checked on the server, in the service layer** (`lib/services/*`, `lib/permissions.ts`). A learner sees only their own labs and the shared box of
  their cohorts; an instructor only their cohorts; admins see everything except passwords. A test (`tests/safety.test.ts`) fails if any API route or page is
  added without an authentication call.
- **Confirm dialogs** name what will happen and how many labs it touches, for destroy, bulk destroy, launch all and offboard.
- **Cleanup sweep** (`lib/cron/cleanup.ts`, every 10 minutes in the server process) queues destroys for labs that are expired, in a cohort that
  ended, in a cohort over its budget cap, or failed more than 30 minutes ago, and times out jobs with no result after 2 hours. Idempotent: an open destroy job
  per lab is reused. It queues at most 50 destroys per run.
- **No secrets in storage.** Job results and logs are scrubbed for passwords, tokens, keys and private keys before they are stored (`lib/secret-scan.ts`), and a test
  dumps every table after a hostile result and fails if a secret pattern is present. Ciphertext lives only in `credentials.ciphertext`.
  A bare password with no label cannot be recognised by pattern, which is why console launches always set `show_passwords=no`.
- Client bundles are scanned for server secret names (`tests/safety.test.ts`, runs when `.next/static` exists).
- **Sign-in.** Admins: the emails in `CONSOLE_ADMIN_EMAILS` and one password of 16+ characters. Students: their own password (PBKDF2-SHA256, 600,000
  iterations). A wrong guess costs a second; for a public machine also turn on the Turnstile check, or a rate limit at the proxy.
- **Requests from other sites** that change anything are refused (`Sec-Fetch-Site`, in `middleware.ts`), on top of the `SameSite=Lax` session cookie.
- **Headers**: a Content Security Policy, `frame-ancestors 'none'`, `nosniff`, HSTS and a strict referrer policy on every response (`next.config.ts`).
- **The container** runs as an unprivileged user (uid 10001) with a read-only root filesystem, no Linux capabilities and `no-new-privileges`; the data
  directory and every key file are owner-only. Base images are pinned by digest, and the Databricks CLI by version and SHA-256.
- **No deployment details in the repo.** `tests/repo-hygiene.test.ts` fails on a committed settings file, database, key or job file, a Turnstile site key or
  a workers.dev account address; the repository-wide `scripts/check_no_pii.py` fails on real emails, account ids and key material.

## Tests

```bash
npm test            # unit and service tests (vitest, in-memory SQLite)
npm run test:e2e    # Playwright against `next dev` with a fake labagent (tests/e2e/fake-labagent.mjs, same contract as `labagent instance create|delete --job`, no cloud)
```

CI (`.github/workflows/console.yml`): lint, types, build, tests, `npm audit` on what ships, and an image build that is started and checked
(secrets made, catalog loaded, non-root, nothing secret in the log).

## Settings

Cloud keys and the launch key come from `~/.labagent` (above). Everything else is in the optional `labagent.env` (`labagent.env.example` explains
each). Defaults: `CONSOLE_ADMIN_EMAILS=admin@labagent.test`, `PUBLIC_URL=http://localhost:3000`. Made on first start unless you set them:
`JWT_SECRET`, `CREDENTIALS_PUBLIC_KEY` and `CREDENTIALS_PRIVATE_KEY`, `CONSOLE_ADMIN_PASSWORD`. Optional: `PUBLIC_URL`, cloud keys and allow-lists,
`RESEND_API_KEY` and `EMAIL_FROM`, `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, `COST_RATES_JSON`, `SOLO_MAX_HOURS`, `DEFAULT_SESSION_HOURS`,
`LABAGENT_JOB_TIMEOUT_MIN`, and for GPU labs `GPU_SSH_KEY_ID`, `GPU_MAX_HOURS`, `GPU_MAX_LIVE_PER_USER`, `GPU_MAX_GPUS_INSTRUCTOR`, `GPU_PRICE_CAPS_JSON`.
