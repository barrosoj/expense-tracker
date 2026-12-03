#!/usr/bin/env bash
# Standard checks for every pull request. Run from anywhere:
#   bash tests/run.sh            # all checks
#   bash tests/run.sh main       # also compare committed changes with branch main (version bump, docs)
# Needs: Node 18+ with Playwright and Chromium (npx playwright install chromium), Deno 2.
set -u
cd "$(dirname "$0")/.."
BASE="${1:-}"
fail=0
step(){ printf '\n== %s\n' "$1"; }
bad(){ printf '  FAIL %s\n' "$1"; fail=1; }
good(){ printf '  ok   %s\n' "$1"; }

if [ -n "$BASE" ]; then
  step "Conventional Commits (commits since $BASE)"
  re='^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9][a-z0-9-]*\))?!?: [^ ].{0,70}[^.]$'
  badc=$(git log --no-merges --format='%h %s' "$BASE"..HEAD | while read -r h s; do
    printf '%s\n' "$s" | grep -Eq "$re" || printf '%s %s\n' "$h" "$s"; done)
  if [ -z "$badc" ]; then good "every commit message follows Conventional Commits"
  else bad "commits not following Conventional Commits (type(scope): description):"; printf '%s\n' "$badc" | sed 's/^/         /'; fi
fi

step "JavaScript syntax"
for f in *.js; do
  if node --check "$f" 2>/tmp/nv-check.txt; then :; else bad "$f"; cat /tmp/nv-check.txt; fi
done
[ $fail -eq 0 ] && good "every .js file in the root folder"

step "Service worker and app version"
missing=$(node -e '
  const s = require("fs").readFileSync("sw.js", "utf8");
  const list = eval(s.match(/var APP_SHELL = (\[[\s\S]*?\]);/)[1]);
  console.log(list.filter(p => p !== "./" && !require("fs").existsSync(p)).join(" "));')
[ -z "$missing" ] && good "every APP_SHELL file exists" || bad "APP_SHELL files missing: $missing"
v_sw=$(sed -n 's/^var CACHE_VERSION = "\(.*\)";/\1/p' sw.js)
v_app=$(sed -n 's/^  var APP_VERSION = "\(.*\)";/\1/p' app.js)
v_html=$(sed -n 's/.*<meta name="nuvanea-version" content="\([^"]*\)".*/\1/p' index.html)
if [ -n "$v_sw" ] && [ "$v_sw" = "$v_app" ] && [ "$v_sw" = "$v_html" ]; then good "same version in sw.js, app.js and index.html ($v_sw)"
else bad "versions differ: sw.js=$v_sw app.js=$v_app index.html=$v_html"; fi
if [ -n "$BASE" ]; then
  shell=$(node -e '
    const s = require("fs").readFileSync("sw.js", "utf8");
    console.log(eval(s.match(/var APP_SHELL = (\[[\s\S]*?\]);/)[1]).filter(p => p !== "./").map(p => p.slice(2)).join("\n"));')
  changed=$(git diff --name-only "$BASE"...HEAD | grep -Fxf <(echo "$shell") || true)
  if [ -n "$changed" ]; then
    if git diff "$BASE"...HEAD -- sw.js | grep -q '^+var CACHE_VERSION'; then good "version bumped (app files changed)"
    else bad "app files changed ($(echo $changed)) but the version was not bumped"; fi
  else good "no APP_SHELL file changed"; fi
fi

step "drive function (Supabase Edge Function)"
if command -v deno >/dev/null; then
  (cd supabase/functions/drive && deno check index.ts index.test.ts >/dev/null && deno lint -q index.ts index.test.ts && deno test -q --allow-env index.test.ts) \
    && good "deno check + lint + tests" || bad "drive function"
else bad "deno is not installed (https://deno.com)"; fi

step "Excel (read and write)"
node tests/excel.test.js || fail=1

step "App in the browser (fake Drive)"
node tests/app.e2e.js || fail=1

step "Mixed versions (old index.html with new app.js)"
node tests/version.e2e.js || fail=1

step "Clickjacking guard (app inside another site's frame)"
node tests/frame.e2e.js || fail=1

if [ -n "$BASE" ]; then
  step "Documentation"
  code=$(git diff --name-only "$BASE"...HEAD | grep -E '^(app|drive|auth|sync|receipt|invoice-qr|excel-writer|xlsx-reader)\.js$|^index\.html$|^supabase/|^config\.js$' || true)
  docs=$(git diff --name-only "$BASE"...HEAD | grep -E '^README\.md$|^privacy\.html$' || true)
  if [ -n "$code" ] && [ -z "$docs" ]; then
    printf '  WARNING code changed but README.md did not: check whether the documentation needs an update\n'
  else good "README/privacy reviewed, or no code changes"; fi
fi

echo
[ $fail -eq 0 ] && echo "ALL OK" || echo "SOME CHECKS FAILED"
exit $fail
