---
name: abrir-pr
description: Mandatory rules for opening or updating a pull request in this repository (Nuvanea). ALWAYS use before creating a PR, before pushing changes to an open PR, or when asked to "open a PR", "abre um PR", "faz PR", "submit the changes". Ensures up-to-date documentation, new tests for what changed, and the standard checks (tests/run.sh) passing.
---

# Opening a PR in Nuvanea

No PR is opened (or updated with a push) until all three are done: **documentation**, **tests** and **standard checks passing**. If something fails and you cannot fix it, **do not open the PR**: tell the user what fails and why.

The app's users speak Portuguese (Portugal): user-facing text (README, `privacy.html`, UI strings, PR title and description) is written in pt-PT. Code comments are in English, like the rest of the code.

## 1. Understand what changed

```bash
git fetch origin main
git diff --stat origin/main...HEAD
git diff origin/main...HEAD
```

List what changes **for the person using the app** (features, screens, files in their Drive, stored data) and what changes **in setup** (Supabase, Google Cloud, secrets, SQL, deploy).

## 2. Documentation (mandatory)

Review each row and update whatever applies. The README is for app users: plain pt-PT, no technical jargon; technical detail goes in code comments.

| If the PR… | Update |
|---|---|
| adds or changes something the user sees | `README.md` → **Funcionalidades** section (and "Notas importantes" for limitations) |
| touches Google Drive, Excel files, folders or models | `README.md` → **Google Drive** section |
| changes what data is stored or sent, or to whom | `privacy.html` (and the page's last-updated date) |
| changes database tables or policies | `supabase/schema.sql` (idempotent: `if not exists`, `drop policy if exists`) and the step in the README |
| changes the `supabase/functions/drive` function | route comment at the top of `index.ts`; secrets/deploy in the README |
| changes the Excel models | `scripts/make-modelos.py`, then regenerate `modelos/` with `python3 scripts/make-modelos.py modelos` |
| changes app files (`*.js`, `index.html`, `styles.css`, …) | bump the version in three places, same value: `CACHE_VERSION` in `sw.js`, `APP_VERSION` in `app.js`, `<meta name="nuvanea-versao">` in `index.html`; a new app file goes into `APP_SHELL` |
| adds tests or checks | **Testes** section of `README.md` |

Code comments: every new or changed function with non-obvious behaviour gets a short comment saying **what and why**.

## 3. Tests for what changed (mandatory)

Every behaviour change comes with at least one new or updated test that would fail without the change. Where:

| Change in | Tests in | How |
|---|---|---|
| `excel-writer.js`, `xlsx-reader.js`, `modelos/` | `tests/excel.test.js` | `check`/`equal` on the rows read back; sample files (fictitious) in `tests/fixtures/` |
| screens, app flows, `drive.js`, `app.js`, `index.html` | `tests/app.e2e.js` | Playwright on the locally served app, with the in-memory fake Drive; `answers` feeds `prompt()` dialogs |
| loading/updating the app (service worker, versions) | `tests/versao.e2e.js` | serve different `index.html` versions with `page.route` |
| `supabase/functions/drive/index.ts` | `supabase/functions/drive/index.test.ts` | `Deno.test` with the Supabase/Google fakes already there |
| something that cannot be automated (e.g. Google's consent screen) | PR description | clear manual test steps |

Rules:
- Test data is always **fictitious** (no real names, emails, tax numbers or amounts of the user).
- Tests never use the internet: everything external is faked (`page.route`, fakes).
- Fix bugs with a test that reproduces them first.

## 4. Standard checks (mandatory)

Commit first (the version and docs checks compare commits with `main`), then:

```bash
bash tests/run.sh origin/main
```

It runs, in order:
1. syntax of every root `.js` file (`node --check`);
2. service worker: `APP_SHELL` files exist, the version matches in `sw.js`, `app.js` and `index.html`, and it went up if any app file changed;
3. drive function: `deno check`, `deno lint` and `deno test`;
4. `tests/excel.test.js`: models open; writing purchases/sales/expenses/fuel;
5. `tests/app.e2e.js`: start-up without errors or CSP blocks, every tab, linking Drive and choosing the folder, default structure created once, purchases and sales saved and read back;
6. `tests/versao.e2e.js`: an old `index.html` with a new `app.js` reloads once and, if still old, shows a notice instead of errors;
7. a warning if code changed but the README did not.

It must end with `TUDO OK`. A documentation warning must be fixed or justified in the PR description.

Requirements: Node 18+ with Playwright and Chromium, Deno 2. If one is missing, install it; do not skip the step.

## 5. Opening the PR

- Branch from an up-to-date `main` (or on top of the open PR it depends on, and say so); never commit to `main` directly.
- Repository: `barrosoj/nuvanea`.
- Short title in pt-PT saying what changes for the user.
- Description (pt-PT) with these sections:

```markdown
## O que muda
(for the app user first; then the technical detail)

## Documentação
(what was updated: README, privacy, schema, comments; or why nothing was needed)

## Testes
- Novos/alterados: (list)
- `bash tests/run.sh origin/main`: TUDO OK (N checks)
- Teste manual: (only for what cannot be automated)

## Configuração necessária
(SQL to run, secrets, function deploy, Google/Supabase settings; or "Nenhuma")
```

After opening, give the user the PR link and what they need to do (merge, setup).
