---
name: open-issue
description: Rules for opening a GitHub issue in this repository (Nuvanea) following industry practice. ALWAYS use before creating an issue, or when asked to "open an issue", "report a bug", "log this", "create a ticket" (also "abre uma issue", "cria uma issue", "regista este bug"). Ensures no duplicates, one problem per issue, the right type and labels, a standard body (bug, feature, security, task), testable acceptance criteria, no personal data, and private reporting for exploitable vulnerabilities.
---

# Opening an issue in Nuvanea

An issue is a written promise of work. Anyone should be able to pick it up months later and understand **what is wrong or wanted, why it matters, and when it is done**, without asking the author. These rules follow common practice in open-source and product teams: GitHub issue forms, user stories with acceptance criteria, and coordinated vulnerability disclosure.

Repository: `barrosoj/nuvanea`. Use the GitHub CLI (`gh`).

## 0. Language: English

Titles, bodies and comments are in English, the same as code, commits and PRs (see the `open-pr` skill). The exception is quoting text the app shows to users, which stays in Portuguese (Portugal), in backticks or a quote: for example the button `Fotografar fatura`, or the error `A leitura não avançou`.

## 1. Before writing

1. **Is it really an issue?**
   - A question about how something works gets answered in the conversation.
   - A one-line fix the user wants now goes straight to a PR (`open-pr` skill). It still gets an issue if it should be tracked.
2. **Look for duplicates**, including closed issues and PRs:
   ```bash
   gh issue list --repo barrosoj/nuvanea --state all --search "<keywords>" --limit 20
   gh pr list --repo barrosoj/nuvanea --state all --search "<keywords>" --limit 10
   ```
   - If an issue already covers it, add a comment with the new information instead of opening another one.
   - If an issue is only related, link it in the new one (`Related to #N`).
3. **One problem per issue.** Split "X is broken and also Y would be nice" into two. If the work is too big for one PR, open a tracking issue with a task list linking the smaller issues.
4. **Reproduce or confirm it** when you can: run the app locally (`.claude/launch.json`) or read the code. Write down what you checked.

## 2. Choose the type

| Type | When | Labels | Template |
|---|---|---|---|
| Bug | Something that used to work, or should work, does not | `bug` | 3a |
| Feature | New behaviour or a change for the user | `enhancement` | 3b |
| Security / privacy | Risk to data, accounts, tokens or the Drive | `security` | 3c, after reading section 4 |
| Task | Docs, refactor, tests, CI, setup, clean-up with no visible change | `documentation` or none | 3d |
| Accessibility | A barrier for people with disabilities | `accessibility` plus `bug` or `enhancement` | 3a or 3b |

- Use only labels that already exist (`gh label list --repo barrosoj/nuvanea`).
- To propose a new label (for example a priority), ask the user first.
- Leave the assignee and milestone empty unless the user says otherwise.

## 3. Title and body

**Title:**
- Says the problem or the result, not the solution.
- Sentence case, no final period, at most 72 characters.
- Optional area prefix, the same areas as commit scopes: `drive`, `excel`, `home`, `visits`, `expenses`, `sw`, `auth`, `sync`, `tests`, …
- Good: `drive: linking fails when the folder link has a resource key`. Good: `home: show the week's agenda`.
- Bad: `Bug`, `Fix drive.js`, `[URGENT] it doesn't work!!!`.

**Body:** start from the matching template below. Keep the headings, and delete the optional ones that do not apply. Write short sentences and lists, not paragraphs.

### 3a. Bug

```markdown
## Summary
One or two sentences: what goes wrong and for whom.

## Steps to reproduce
1. …
2. …
3. …

## Expected behaviour
…

## Actual behaviour
… (exact error text in a code block; screenshots welcome, redacted)

## Environment
- App version: v… (the `nuvanea-version` meta in `index.html`, or Opções in the app)
- Device / OS / browser: …
- Installed as an app (PWA) or in the browser; online or offline
- Google Drive linked: yes / no

## Impact
Who is affected, how often, and whether there is a workaround. Severity: critical / major / minor / trivial.

## Possible cause (optional)
Permalinks to the code (with the commit SHA, not `main`) and what you suspect.
```

### 3b. Feature

```markdown
## Problem
What the user cannot do today, or what is slow or painful. Real context, not the solution.

## User story
As a <field sales rep / admin / …>, I want <capability> so that <benefit>.

## Proposed solution
What changes on screen, in the data, and in the Drive. Mock-ups or sketches welcome.

## Acceptance criteria
- [ ] Given <context>, when <action>, then <observable result>.
- [ ] …
- [ ] Works offline / on a 375 px phone / in light and dark mode (keep the ones that apply)
- [ ] Tests cover it (`tests/app.e2e.js`, `tests/excel.test.js`, …) and README → Features is updated

## Alternatives considered (optional)
…

## Out of scope (optional)
What this issue deliberately does not do.

## Setup impact
Supabase SQL, secrets, Google Cloud settings, privacy policy, or "None expected".
```

### 3c. Security / privacy (not exploitable, or already public)

```markdown
## Summary
The weakness, in one or two sentences.

## Affected component
Files, functions, settings or third-party services (permalinks).

## Impact
What an attacker could get or do, and under which conditions. Severity: critical / high / medium / low (CVSS v3.1 vector if known).

## Remediation
- [ ] …
- [ ] …

## Notes
Side effects of the fix (for example users having to link the Drive again), and references (OWASP, vendor docs).
```

### 3d. Task

```markdown
## Goal
What will be true when this is done, and why it matters.

## Tasks
- [ ] …
- [ ] …

## Definition of done
How to check it (command, test, page), and which docs change.
```

## 4. Security: decide before writing anything

The repository is **public**, and so are its issues.

- If the weakness can be **exploited right now** (for example a leaked secret, a way to read another user's data, or an auth bypass), do **not** open a public issue and do not describe the exploit anywhere public.
  - Tell the user, and suggest a private report: the **Security** tab → **Report a vulnerability** (GitHub private vulnerability reporting), or a private message to the owner `barrosoj`.
  - A leaked secret must also be **rotated first**, before it is reported.
- Hardening ideas and risks that need no secret knowledge can be public issues, using template 3c. Examples: narrower OAuth scopes, adding HSTS, DMARC.
- Never paste tokens, keys, cookies, `.env` content or full request logs. Redact them as `***`.

## 5. Quality and privacy checklist

Check every item before creating the issue:

- [ ] No duplicate found (section 1), and related issues and PRs are linked.
- [ ] One problem per issue; the title follows section 3.
- [ ] A bug has steps that someone else can follow, plus expected vs actual behaviour.
- [ ] Every acceptance criterion can be checked by a test or a clear manual step.
- [ ] **No personal data:** no real client names, emails, phone numbers, tax numbers (NIF), addresses, amounts, receipts or Drive links of the user. Use fictitious examples (`Cliente Exemplo`, `123456789`) and redact screenshots.
- [ ] Code references are permalinks (`https://github.com/barrosoj/nuvanea/blob/<sha>/app.js#L10-L20`).
- [ ] Labels come from the existing list.

## 6. Create it

1. Show the user the title, labels and body, and wait for a yes. Opening an issue publishes text. Skip this step only when the user already asked for the issue to be created as written.
2. Write the body to a temporary file (outside the repository) and create the issue:
   ```bash
   gh issue create --repo barrosoj/nuvanea \
     --title "drive: linking fails when the folder link has a resource key" \
     --label bug \
     --body-file /path/to/issue-body.md
   ```
3. Give the user the issue link.
4. When work starts, the PR (see the `open-pr` skill) says `Closes #N` in its description so the issue closes on merge.
5. For a tracking issue, list the sub-issues as a task list (`- [ ] #N`) so their progress shows up on it.
