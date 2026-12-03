---
name: open-pr
description: Mandatory rules for opening or updating a pull request in this repository (Nuvanea). ALWAYS use before creating a PR, before pushing changes to an open PR, or when asked to "open a PR", "submit the changes" (also "abre um PR", "faz PR"). Ensures Conventional Commits, everything in English, documentation is up to date, new tests cover what changed, and the standard checks (tests/run.sh) pass.
---

# Opening a PR in Nuvanea

No PR is opened (or updated with a push) until all of these are done: **Conventional Commits**, **English**, **documentation**, **tests** and **standard checks passing**. If something fails and you cannot fix it, **do not open the PR**: tell the user what fails and why.

## 0. Language: English

Everything in the repository is written in English: file and folder names, code, identifiers, comments, documentation (README, skills), tests and their output, scripts, commit messages, branch names, PR titles and descriptions.

The only exception is **text the app's users see while using the app**, which stays in Portuguese (Portugal): UI strings in `index.html`/`*.js`, error messages shown to the user (including the ones the `drive` function returns), `privacy.html`, and the names of the folders, Excel files, sheets and columns the app creates in the user's Google Drive (`Compras`, `Vendas`, `Despesas`, `Despesas.xlsx`, `Janeiro`, …). Tests may match those Portuguese strings.

## 0b. Conventional Commits

Every commit in this repository follows [Conventional Commits 1.0](https://www.conventionalcommits.org/en/v1.0.0/), and so does every PR title (PRs may be squash-merged, and the PR title becomes the commit on `main`):

```
<type>[optional scope][!]: <description>

[optional body]

[optional footer(s)]
```

- `type`: `feat` (user-visible feature), `fix` (bug fix), `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- `scope` (optional, lowercase): the area, e.g. `drive`, `excel`, `home`, `sw`, `tests`, `skill`.
- `!` after the type/scope, or a `BREAKING CHANGE:` footer, for changes that break existing setups (e.g. a new required secret).
- Description: English, imperative, lowercase start, no final period, at most 72 characters for the whole first line.
- Body: what and why, wrapped at 72 columns. Keep the attribution footer lines.
- Merge commits you create yourself also use it, e.g. `chore: merge main into feat/purchases-sales-page`.
- Branch names: English, `type/short-description` (e.g. `feat/purchases-sales-page`, `fix/mixed-versions`).

`tests/run.sh <base>` fails if a non-merge commit since `<base>` breaks the format. Fix an unpushed message with `git commit --amend` or `git rebase`; never rewrite commits that are already pushed without the user's explicit approval.

## 1. Understand what changed

```bash
git fetch origin main
git diff --stat origin/main...HEAD
git diff origin/main...HEAD
```

List what changes **for the person using the app** (features, screens, files in their Drive, stored data) and what changes **in setup** (Supabase, Google Cloud, secrets, SQL, deploy). Check the diff for Portuguese outside the exception above.

## 2. Documentation (mandatory)

Review each row and update whatever applies.

| If the PR… | Update |
|---|---|
| adds or changes something the user sees | `README.md` → **Features** (and **Important notes** for limitations) |
| touches Google Drive, Excel files, folders or templates | `README.md` → **Google Drive** |
| changes what data is stored or sent, or to whom | `privacy.html` (Portuguese, user-facing) and its last-updated date |
| changes database tables or policies | `supabase/schema.sql` (idempotent: `if not exists`, `drop policy if exists`) and the setup step in the README |
| changes the `supabase/functions/drive` function | route comment at the top of `index.ts`; secrets/deploy in the README |
| changes the Excel templates | `scripts/make-templates.py`, then regenerate with `python3 scripts/make-templates.py templates` |
| changes app files (`*.js`, `index.html`, `styles.css`, …) | bump the version in three places, same value: `CACHE_VERSION` in `sw.js`, `APP_VERSION` in `app.js`, `<meta name="nuvanea-version">` in `index.html`; a new app file goes into `APP_SHELL` |
| adds tests or checks | **Tests** section of `README.md` |

Code comments: every new or changed function with non-obvious behaviour gets a short comment saying **what and why**.

## 3. Tests for what changed (mandatory)

Every behaviour change comes with at least one new or updated test that would fail without the change. Where:

| Change in | Tests in | How |
|---|---|---|
| `excel-writer.js`, `xlsx-reader.js`, `templates/` | `tests/excel.test.js` | `check`/`equal` on the rows read back; sample files (fictitious) in `tests/fixtures/` |
| screens, app flows, `drive.js`, `app.js`, `index.html` | `tests/app.e2e.js` | Playwright on the locally served app, with the in-memory fake Drive; `answers` feeds `prompt()` dialogs |
| loading/updating the app (service worker, versions) | `tests/version.e2e.js` | serve different `index.html` versions with `page.route` |
| security in the page (`frame-guard.js`, CSP) | `tests/frame.e2e.js` (or a new `tests/*.e2e.js`) | load the app the way an attacker would (framed, other origin) |
| `supabase/functions/drive/index.ts` | `supabase/functions/drive/index.test.ts` | `Deno.test` with the Supabase/Google fakes already there |
| something that cannot be automated (e.g. Google's consent screen) | PR description | clear manual test steps |

Rules:
- Test data is always **fictitious** (no real names, emails, tax numbers or amounts of the user).
- Tests never use the internet: everything external is faked (`page.route`, fakes).
- Fix bugs with a test that reproduces them first.

## 4. Standard checks (mandatory)

Commit first (the version and documentation checks compare commits with `main`), then:

```bash
bash tests/run.sh origin/main
```

It runs, in order:
0. with a base: every non-merge commit since the base follows Conventional Commits;
1. syntax of every root `.js` file (`node --check`);
2. service worker and version: `APP_SHELL` files exist, the version matches in `sw.js`, `app.js` and `index.html`, and it went up if any app file changed;
3. drive function: `deno check`, `deno lint` and `deno test`;
4. `tests/excel.test.js`: templates open; writing purchases/sales/expenses/fuel;
5. `tests/app.e2e.js`: start-up without errors or CSP blocks, every tab, linking Drive and choosing the folder, default structure created once, the purchases and sales page saving and reading back;
6. `tests/version.e2e.js`: an old `index.html` with a new `app.js` reloads once and, if still old, shows a notice instead of errors;
7. `tests/frame.e2e.js`: the app hides itself (or takes over the window) inside another site's frame;
8. a warning if code changed but the README did not.

It must end with `ALL OK`. A documentation warning must be fixed or justified in the PR description.

Requirements: Node 18+ with Playwright and Chromium, Deno 2. If one is missing, install it; do not skip the step.

## 5. Opening the PR

- Branch from an up-to-date `main` (or on top of the open PR it depends on, and say so); never commit to `main` directly.
- Repository: `barrosoj/nuvanea`.
- Title in Conventional Commits form, in English, saying what changes for the user (e.g. `feat(home): add a purchases and sales page`).
- Description with these sections:

```markdown
## What changes
(for the app user first; then the technical detail)

## Documentation
(what was updated: README, privacy, schema, comments; or why nothing was needed)

## Tests
- New/changed: (list)
- `bash tests/run.sh origin/main`: ALL OK (N checks)
- Manual test: (only for what cannot be automated)

## Setup needed
(SQL to run, secrets, function deploy, Google/Supabase settings; or "None")
```

After opening, give the user the PR link and what they need to do (merge, setup).
