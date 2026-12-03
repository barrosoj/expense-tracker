# Nuvanea — personal and business expenses

A simple app to track expenses and organise tasks, meetings and projects. It runs on a computer or a phone and keeps working without an internet connection.

**Open the app:** https://nuvanea.com/

The app's interface is in Portuguese (Portugal); button and screen names below are quoted as they appear in the app.

## Features

- **Expenses ("Despesas"):** record date, amount, category, supplier, description and client. See totals per category and per day, month by month, and export the monthly expenses as CSV.
- **Invoices by QR code:** in "Fotografar fatura", the app reads the QR code of Portuguese invoices and fills in date, amount and description; it stores the seller's tax number (NIF), the document number, the ATCUD and the VAT, warns if the invoice was already recorded and includes these fields in the CSV export. Everything is read on the device itself, without internet; without a readable QR code, it reads the receipt's text instead.
- **Visit plan:** on the home screen ("Início"), choose the clients to visit each day (from the list or the map), optimise the order by road from your location (with the km and driving time between visits), open the route in Google Maps or follow visit by visit in Waze ("Próxima visita no Waze" or ➤ on each client), and mark each visit as done. Each visit is added to Meetings, where you write the notes. Road distances come from the OpenStreetMap routing service (OSRM), which only receives the visits' coordinates; offline, the app uses straight-line distances.
- **Agenda on the home screen:** the next 7 days in one list — meetings (with time), planned visits, task deadlines and project milestones — with overdue items at the top, week navigation and "+" on each day to schedule a meeting.
- **Pre-visit summary:** on each planned visit (☰ button), or automatically when you are less than ~300 m from the client with the app open, it shows the last contact, the notes of the latest visits and meetings and the open topics: pending meeting actions, tasks (overdue first) and active projects with their next milestone.
- **Purchases and sales ("Compras e vendas"):** the home screen shows, month by month, the sale value and the purchases per brand, read from the Excel files in your Google Drive. To enter or change the values of a month of the current year, open the **Compras e vendas** page ("+ Registar valor de venda", "+ Registar compras" or tap a brand's value): it has the month's sale value and one field per brand, you can add new brands, and **Gravar** (save) writes everything to those Excel files at once.
- **Expenses in Excel:** expenses are written automatically to the `Despesas YYYY.xlsx` monthly map, and fleet-card fuel to `Combustiveis YYYY-MM.xlsx`, in the Despesas folder of your Google Drive.
- **Tasks ("Tarefas"):** organise tasks by status, priority, client and deadline.
- **Meetings ("Reuniões"):** keep preparation, notes, summary and follow-up actions.
- **Projects ("Projetos"):** track status, description and attached documents.
- **Clients ("Clientes"):** create clients and link them to tasks, meetings, projects and expenses.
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
   - `ALLOWED_EMAILS`: the app accounts allowed to use Drive, comma-separated (prefer explicit addresses over `*`, which allows every account).
   - Optional: `ALLOWED_ORIGINS`.
5. **Deploy:** `supabase functions deploy drive --no-verify-jwt` (Google's redirect back arrives without a session; every other operation checks the session inside the function). When a change touches both the app and the function, merge the app first (wait for GitHub Pages to publish it), then deploy the function.
6. **Clean-up:** in the old OAuth client, remove `https://nuvanea.com/drive-auth.html` (the page no longer exists).

## Security

How the points raised in barrosoj/nuvanea#14 are handled, and what has to be done outside the code.

- **Linking Drive is bound to the browser that started it.** Google's consent page sends the browser back with a sealed, short-lived pending link; the app confirms it with the same user's session and a secret that only the starting browser holds. A consent link sent to someone else links nothing, and that person's Google grant is revoked.
- **Clickjacking:** GitHub Pages cannot send `X-Frame-Options` or `frame-ancestors`, so `frame-guard.js` hides the app (and tries to take over the window) when another site frames it. `Strict-Transport-Security` (HSTS) also needs a proxy that can set headers, such as Cloudflare in front of GitHub Pages.
- **Public source code:** the repository and the site are public, so never commit secrets: they live only in Supabase (Edge Functions → Secrets). In GitHub → Settings → Advanced Security, turn on **Secret Protection** (secret scanning) and **Push protection**. Making the repository private would hide the code, but GitHub Pages on a private repository needs a paid plan.
- **Drive access is the full `drive` scope.** The function confines every request to the chosen folder, but a stolen refresh token reaches the whole Drive. Keep `DRIVE_TOKEN_KEY` and the Supabase service role key only in Supabase; if either may have leaked, rotate the service role key (Supabase → Project Settings → API Keys) and `DRIVE_TOKEN_KEY` (every user then links Drive again). The narrower `drive.file` scope would need the Google Picker to choose the folder.
- **Accounts:** in Supabase → Authentication → Sign In / Providers, turn off **Allow new users to sign up**, and set `ALLOWED_EMAILS` to explicit addresses.
- **Email spoofing (DMARC):** the domain has SPF but no DMARC record. In the DNS zone (Amen), add a TXT record named `_dmarc` with `v=DMARC1; p=quarantine; rua=mailto:<an address of yours for reports>`.
- **Author email in commits:** in GitHub → Settings → Emails, turn on **Keep my email addresses private** and **Block command line pushes that expose my email**, and commit with the `…@users.noreply.github.com` address GitHub shows there (`git config --global user.email <that address>`). Commits already pushed keep the old address.

## Running locally

`python local_server.py --open` (or double-click `open-app.cmd` on Windows) serves the app at http://127.0.0.1:8080, reachable only from this computer.

## Tests

Before every pull request, run the standard checks (commit messages, syntax, versions and service worker, the `drive` function, Excel read/write, the app in a browser with a fake Google Drive, app updates with mixed file versions, and the clickjacking guard):

```bash
bash tests/run.sh origin/main
```

It needs Node 18+ with Playwright (`npm install --no-save playwright && npx playwright install chromium`) and [Deno](https://deno.com) 2, and must end with `ALL OK`. Commit messages and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) (`feat(home): …`, `fix(sw): …`, `docs: …`). The rules for opening a PR (Conventional Commits, English, documentation and tests required) are in the skill `.claude/skills/open-pr/SKILL.md`, which Claude Code follows automatically. The `drive` function's tests can also run on their own: `deno test --allow-env supabase/functions/drive/index.test.ts`.
