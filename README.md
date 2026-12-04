# Nuvanea — personal and business expenses

A simple app to track expenses and organise tasks, meetings and projects. It runs on a computer or a phone and keeps working without an internet connection.

**Open the app:** https://nuvanea.com/

The app's interface is in Portuguese (Portugal); button and screen names below are quoted as they appear in the app.

## Features

- **Expenses ("Despesas"):** record date, amount, category, supplier, description and client. See totals per category and per day, month by month, and export the monthly expenses as CSV.
- **Invoices by QR code:** in "Fotografar fatura", the app reads the QR code of Portuguese invoices and fills in date, amount and description; it stores the seller's tax number (NIF), the document number, the ATCUD and the VAT, warns if the invoice was already recorded and includes these fields in the CSV export. Everything is read on the device itself, without internet; without a readable QR code, it reads the receipt's text instead.
- **Visit plan:** on the home screen ("Início"), choose the clients to visit each day (from the list or the map), optimise the order by road from your location (with the km and driving time between visits), open the route in Google Maps or follow visit by visit in Waze ("Próxima visita no Waze" or ➤ on each client), and mark each visit as done. Each visit is added to Meetings, where you write the notes. Road distances come from the OpenStreetMap routing service (OSRM), which only receives coordinates (the visits', and your position or the km report's starting point when used), never client names; offline, the app uses straight-line distances.
- **Agenda on the home screen:** the next 7 days in one list — meetings (with time), planned visits, task deadlines and project milestones — with overdue items at the top, week navigation and "+" on each day to schedule a meeting.
- **Pre-visit summary:** on each planned visit (☰ button), or automatically when you are less than ~300 m from the client with the app open, it shows the last contact, the notes of the latest visits and meetings and the open topics: pending meeting actions, tasks (overdue first) and active projects with their next milestone.
- **Purchases and sales ("Compras e vendas"):** the home screen shows, month by month, the sale value and the purchases per brand, read from the Excel files in your Google Drive. To enter or change the values of a month of the current year, open the **Compras e vendas** page ("+ Registar valor de venda", "+ Registar compras" or tap a brand's value): it has the month's sale value and one field per brand, you can add new brands, and **Gravar** (save) writes everything to those Excel files at once.
- **Km report ("Relatório de km"):** in Despesas, for the month shown, lists each day with visits done, the clients in visit order and the road km of the day, with the month's total, and exports it as CSV. With a starting point set (home or office, kept only on this device), each day counts the trip out, through the visits and back; without it, only the km between visits. Visits of clients without a location are listed but add no km; when the routing service does not answer, straight-line km are shown with "≈".
- **Expenses in Excel:** expenses are written automatically to the `Despesas YYYY.xlsx` monthly map, and fleet-card fuel to `Combustiveis YYYY-MM.xlsx`, in the Despesas folder of your Google Drive.
- **Tasks ("Tarefas"):** organise tasks by status, priority, client and deadline. A task can repeat every week, every 2 weeks or every month: when you finish it, the next one is created with the next due date.
- **Meetings ("Reuniões"):** keep preparation, notes, summary and follow-up actions. Each follow-up action is also a task in Tarefas, linked to its meeting, with an optional due date that puts it in the agenda; marking it done in either place updates both. Actions saved by older versions are moved to tasks automatically. The list shows the next meetings and visits first and the history below, and can show only meetings, only visits or only tool trials.
- **Tool trial report ("Ensaio de ferramenta"):** in Meetings, "+ Ensaio de ferramenta" records a cutting tool trial at a client: operation (milling, turning or drilling), machine (type, control — Fanuc, Siemens, Heidenhain, Mazatrol, Fagor, OSP —, spindle taper from BT40/BT50, SK40/SK50, HSK-A63/HSK-A100, CAT40, Capto and VDI, max speed, power, stability), coolant, workpiece material and the current tool next to the proposed one (brand, reference, D, z, Vc, fz/fn, ap, ae, tool life, cycle time, price). The app calculates S, F, metal removal rate, estimated power and tool cost per part, shows the productivity gain and warns when S or power exceed the machine. **Concluir ensaio** (conclude) only saves when every required field is filled and lists what is missing; **Guardar rascunho** saves a draft. The trial is kept as a meeting, so it appears in the agenda and in the client's history, and the next step becomes a follow-up action. **PDF** opens the print dialog with a clean A4 report of the trial (also for a draft, marked as such): choose "Guardar como PDF" (save as PDF) to send it to the client. The report is made on the device.
  - **Workpiece material in any standard:** type the designation as it comes (W.Nr. 1.2738, DIN/EN C45 or EN-GJS-400-15, AISI 316L, JIS SUS304, UNS, trade names such as Inconel 718 or Hardox 500). A built-in list of common materials, and the number pattern of each standard for the rest, fill in the ISO group with its subgroup (P0–P6, M1–M3, K1–K3, N1–N5, S1–S4, H1–H4, as in the tool catalogues; the letter alone is also accepted), the typical hardness and kc1 of that subgroup, and the form says which material it found. A hardness typed with the name ("1.2379 60 HRC") is used and chooses the subgroup: from 44 HRC the group is H (H1 44–48, H2 48–55, H3 56–60, H4 above 60 HRC), and alloy or stainless steel of 340–450 HB is P4 or P6. Values chosen by hand are never overwritten.
  - **Photos:** add photos of the part, the cutting edge, the chips or the set-up (camera or gallery), each with a caption. They are made smaller on the device (longest side 1600 px) and kept only on this device, like project documents; the trial keeps their names and captions. They go into the PDF. On another device the report says the photo is kept elsewhere. Deleting the trial deletes its photos.
- **Projects ("Projetos"):** track status, description and attached documents.
- **Clients ("Clientes"):** create clients and link them to tasks, meetings, projects and expenses. The client sheet shows the client's history: open tasks, next meetings and visits, the latest contacts, projects and this year's expenses, with "+ Tarefa" and "+ Reunião" for that client.
- **Search ("Pesquisar"):** one search box (button at the top, or Ctrl+K) finds clients, tasks, meetings, visits, projects and expenses by title, notes, summaries, work points, supplier and more, ignoring accents.
- **Quick create:** on Início, "+ Novo" asks what to create: task, meeting, visit, expense or client.
- **Calendar reminders:** "Adicionar ao calendário" in a meeting or task saves an `.ics` file that the phone's calendar opens, with a reminder 15 minutes before (or at 9:00 the day before, for a date without time). It is created on the device; nothing is sent anywhere.
- **Sync across devices:** sign in with Google to keep the data in the cloud and see the same data on another device. Changes sync when online; you can also use **Sincronizar agora** (sync now).
- **Offline mode:** changes are stored on the device and sync when the connection comes back.
- **Backups:** use **Exportar cópia** and **Importar cópia** (export/import a copy) to save or move the data manually.
- **Per-account privacy:** each Google account has its own data; two different accounts never share expenses, tasks or projects.
- **Session:** the app asks you to sign in again after two hours on a device.

## Using it on a phone

Open the address above in the browser and sign in with your Google account. For quick access, add the app to the home screen from the **Share** menu on iPhone/iPad or the browser menu on Android.

## Important notes

- Documents attached to projects are stored only on the device where they were added; they are not synced or included in backups.
- The app needs internet to sign in and sync. Offline, you can keep using the data already on that device.
- The two-hour session is enforced by the app on the device. The app is not a substitute for accounting or tax advice.

## Google Drive (one-time setup)

Each user links **their own** Google Drive and chooses a folder (the **Google Drive** button in the account menu, or the banner on the home screen). The app reads Purchases and Sales from that folder and writes Expenses to Excel files in it. The browser never receives a Google token: the app talks to the Supabase `drive` function (`supabase/functions/drive`), which keeps each user's token **encrypted** in the `drive_links` table (not readable from the browser) and only touches the folder that user chose and its sub-folders.

When the folder is linked, the app creates whatever is missing: the **Compras**, **Vendas** and **Despesas** sub-folders, with the blank Excel templates from `templates/` (`Compras.xlsx`, `Vendas.xlsx`, `Despesas.xlsx`, `Combustiveis.xlsx`). Anything that already exists is never changed. The templates are generated by `python3 scripts/make-templates.py templates`. Folder, file, sheet and column names stay in Portuguese because the user sees them in Drive and Excel.

On the **Compras e vendas** page (opened from the home screen) you can enter purchases (per brand) and the sale value of each month of the current year: the app writes each value into the right cell of the Excel file in the Compras or Vendas folder (a new brand gets a new row) and leaves the rest of the file as it was. The files must be `.xlsx` (not native Google Sheets).

Server setup (once, for all users):

1. **Database:** run `supabase/schema.sql` again in the Supabase SQL Editor (it creates the `drive_links` table).
2. **Google Cloud:** in the project with the Drive API enabled, create an OAuth client of type **"Web application"** with the redirect URI `https://koqetdjtgecjpmckzeld.supabase.co/functions/v1/drive/callback`.
3. **Consent screen:** fill in Branding (`https://nuvanea.com/`, policy `https://nuvanea.com/privacy.html`, authorised domain `nuvanea.com`) and **publish the app**. In "Testing" only test users can sign in and tokens expire after 7 days. Full Drive access is a "restricted" scope: without Google verification, the app works for up to 100 users with the "unverified app" warning.
4. **Function secrets** (Supabase → Edge Functions → Secrets):
   - `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from the client in step 2;
   - `DRIVE_TOKEN_KEY`: a long random string (for example the output of `openssl rand -base64 48`). It encrypts the tokens: if you change it, every user has to link Drive again;
   - `ALLOWED_EMAILS`: the app accounts allowed to use Drive, comma-separated, or `*` for all.
   - Optional: `ALLOWED_ORIGINS`.
5. **Deploy:** `supabase functions deploy drive --no-verify-jwt` (Google's redirect back arrives without a session; every other operation checks the session inside the function).
6. **Clean-up:** in the old OAuth client, remove `https://nuvanea.com/drive-auth.html` (the page no longer exists).

## Running locally

`python local_server.py --open` (or double-click `open-app.cmd` on Windows) serves the app at http://127.0.0.1:8080, reachable only from this computer.

### Test-data mode

Open http://127.0.0.1:8080/?testdata to try every feature on fictitious data without signing in. The app loads `tests/fixtures/sample-data.json` (clients with and without a location, tasks late/today/without a due date, meetings with times and actions, today's visit plan, projects with stages, and expenses of several kinds, including fleet fuel and an invoice read from a QR code). Dates written as `@today`, `@today+N` or `@today-N` become real dates when the data is loaded, so the agenda and deadlines always look current.

- Everything stays in this browser, in its own store: nothing goes to Supabase or the Google Drive, and the real account's data is not touched.
- Whatever you test (new meetings, expenses, edits) stays recorded between visits until you press **Repor dados**. **Sair** goes back to the normal sign-in.
- The mode only works on `localhost`/`127.0.0.1`; on the published site `?testdata` is ignored.
- To keep a new test scenario for everyone, add it to `tests/fixtures/sample-data.json` (fictitious data only; **Exportar cópia** gives the JSON of what you tested).

## Tests

Before every pull request, run the standard checks (syntax, versions and service worker, the `drive` function, Excel read/write, the app in a browser with a fake Google Drive, and app updates with mixed file versions):

```bash
bash tests/run.sh origin/main
```

`tests/testdata.e2e.js` checks the test-data mode (fixture loaded, nothing sent to the cloud, changes kept, reset, not available on a public address).

It needs Node 18+ with Playwright (`npm install --no-save playwright && npx playwright install chromium`) and [Deno](https://deno.com) 2, and must end with `ALL OK`. Commit messages and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (`feat(home): …`, `fix(sw): …`, `docs: …`). The rules for opening a PR (Conventional Commits, English, documentation and tests required) are in the skill `.claude/skills/open-pr/SKILL.md`, which Claude Code follows automatically. The `drive` function's tests can also run on their own: `deno test --allow-env supabase/functions/drive/index.test.ts`.
