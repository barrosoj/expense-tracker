#!/usr/bin/env bash
# Standard checks for every pull request. Run from anywhere:
#   bash tests/run.sh            # all checks
#   bash tests/run.sh main       # also compare with branch main (service-worker version, docs)
# Needs: Node 18+ with Playwright and Chromium (npx playwright install chromium), Deno 2.
set -u
cd "$(dirname "$0")/.."
BASE="${1:-}"
fail=0
step(){ printf '\n== %s\n' "$1"; }
bad(){ printf '  FAIL %s\n' "$1"; fail=1; }
good(){ printf '  ok   %s\n' "$1"; }

step "Sintaxe do JavaScript da app"
for f in *.js; do
  if node --check "$f" 2>/tmp/nv-check.txt; then :; else bad "$f"; cat /tmp/nv-check.txt; fi
done
[ $fail -eq 0 ] && good "todos os ficheiros .js na raiz"

step "Service worker"
missing=$(node -e '
  const s = require("fs").readFileSync("sw.js", "utf8");
  const list = eval(s.match(/var APP_SHELL = (\[[\s\S]*?\]);/)[1]);
  console.log(list.filter(p => p !== "./" && !require("fs").existsSync(p)).join(" "));')
[ -z "$missing" ] && good "todos os ficheiros do APP_SHELL existem" || bad "ficheiros do APP_SHELL em falta: $missing"
v_sw=$(sed -n 's/^var CACHE_VERSION = "\(.*\)";/\1/p' sw.js)
v_app=$(sed -n 's/^  var APP_VERSION = "\(.*\)";/\1/p' app.js)
v_html=$(sed -n 's/.*<meta name="nuvanea-versao" content="\([^"]*\)".*/\1/p' index.html)
if [ -n "$v_sw" ] && [ "$v_sw" = "$v_app" ] && [ "$v_sw" = "$v_html" ]; then good "versão igual em sw.js, app.js e index.html ($v_sw)"
else bad "versões diferentes: sw.js=$v_sw app.js=$v_app index.html=$v_html"; fi
if [ -n "$BASE" ]; then
  shell=$(node -e '
    const s = require("fs").readFileSync("sw.js", "utf8");
    console.log(eval(s.match(/var APP_SHELL = (\[[\s\S]*?\]);/)[1]).filter(p => p !== "./").map(p => p.slice(2)).join("\n"));')
  changed=$(git diff --name-only "$BASE"...HEAD | grep -Fxf <(echo "$shell") || true)
  if [ -n "$changed" ]; then
    if git diff "$BASE"...HEAD -- sw.js | grep -q '^+var CACHE_VERSION'; then good "CACHE_VERSION mudou (ficheiros da app alterados)"
    else bad "ficheiros da app mudaram ($(echo $changed)) mas o CACHE_VERSION do sw.js não"; fi
  else good "nenhum ficheiro do APP_SHELL mudou"; fi
fi

step "Função drive (Supabase Edge Function)"
if command -v deno >/dev/null; then
  (cd supabase/functions/drive && deno check index.ts index.test.ts >/dev/null && deno lint -q index.ts index.test.ts && deno test -q --allow-env index.test.ts) \
    && good "deno check + lint + testes" || bad "função drive"
else bad "deno não está instalado (https://deno.com)"; fi

step "Excel (leitura e escrita)"
node tests/excel.test.js || fail=1

step "App no navegador (Drive falsa)"
node tests/app.e2e.js || fail=1

step "Versões misturadas (index.html antigo com app.js novo)"
node tests/versao.e2e.js || fail=1

if [ -n "$BASE" ]; then
  step "Documentação"
  code=$(git diff --name-only "$BASE"...HEAD | grep -E '^(app|drive|auth|sync|receipt|invoice-qr|excel-writer|xlsx-reader)\.js$|^index\.html$|^supabase/|^config\.js$' || true)
  docs=$(git diff --name-only "$BASE"...HEAD | grep -E '^README\.md$|^privacy\.html$' || true)
  if [ -n "$code" ] && [ -z "$docs" ]; then
    printf '  AVISO o código mudou mas o README.md não: confirma se a documentação precisa de ser atualizada\n'
  else good "README/privacidade revistos ou sem alterações de código"; fi
fi

echo
[ $fail -eq 0 ] && echo "TUDO OK" || echo "HÁ FALHAS"
exit $fail
