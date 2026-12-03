---
name: abrir-pr
description: Regras obrigatórias para abrir ou atualizar um pull request neste repositório (Nuvanea). Usa SEMPRE antes de criar um PR, antes de fazer push de alterações para um PR aberto, ou quando pedirem "abre um PR", "faz PR", "submete as alterações". Garante documentação atualizada, testes novos para o que mudou e a bateria de testes padrão (tests/run.sh) a passar.
---

# Abrir um PR no Nuvanea

Nenhum PR é aberto (nem atualizado com push) sem os três pontos abaixo cumpridos: **documentação**, **testes** e **verificações padrão a passar**. Se alguma coisa não passar e não a conseguires resolver, **não abras o PR**: explica ao utilizador o que falha e porquê.

## 1. Perceber o que mudou

```bash
git fetch origin main
git diff --stat origin/main...HEAD
git diff origin/main...HEAD
```

Faz a lista do que muda **para quem usa a app** (funcionalidades, ecrãs, ficheiros na Drive, dados guardados) e do que muda **na configuração** (Supabase, Google Cloud, segredos, SQL, deploy).

## 2. Documentação (obrigatório)

Revê cada ponto e atualiza o que se aplicar. Escreve em português de Portugal, para quem usa a app (sem jargão técnico) no README; detalhes técnicos ficam nos comentários do código.

| Se o PR… | Atualiza |
|---|---|
| acrescenta ou muda algo que o utilizador vê | `README.md` → secção **Funcionalidades** (e "Notas importantes" se houver limitações) |
| mexe na Google Drive, Excel, pastas ou modelos | `README.md` → secção **Google Drive** |
| muda que dados são guardados, enviados ou a quem | `privacy.html` (e a data de atualização da página) |
| muda tabelas ou políticas da base de dados | `supabase/schema.sql` (idempotente: `if not exists`, `drop policy if exists`) e o passo no README |
| muda a função `supabase/functions/drive` | comentário de rotas no topo de `index.ts`; segredos/deploy no README |
| muda os Excel modelo | `scripts/make-modelos.py` e volta a gerar `modelos/` com `python3 scripts/make-modelos.py modelos` |
| muda ficheiros da app (`*.js`, `index.html`, `styles.css`, …) | sobe a versão nos três sítios, com o mesmo valor: `CACHE_VERSION` em `sw.js`, `APP_VERSION` em `app.js` e `<meta name="nuvanea-versao">` em `index.html`; ficheiro novo da app → junta-o ao `APP_SHELL` |
| acrescenta testes ou verificações | secção **Testes** do `README.md` |

Comentários no código: cada função nova ou alterada com comportamento não óbvio leva um comentário curto (em inglês, como o resto do código) a dizer **o quê e porquê**.

## 3. Testes para o que mudou (obrigatório)

Cada alteração de comportamento traz pelo menos um teste novo ou atualizado que falharia sem a alteração. Onde pôr:

| Alteração em | Testes em | Como |
|---|---|---|
| `excel-writer.js`, `xlsx-reader.js`, `modelos/` | `tests/excel.test.js` | `check`/`equal` sobre as linhas lidas de volta; ficheiros de exemplo (fictícios) em `tests/fixtures/` |
| ecrãs, fluxos da app, `drive.js`, `app.js`, `index.html` | `tests/app.e2e.js` | Playwright na app servida localmente, com a Drive falsa em memória; usa `answers` para os `prompt()` |
| `supabase/functions/drive/index.ts` | `supabase/functions/drive/index.test.ts` | `Deno.test` com os fakes de Supabase/Google que já lá estão |
| algo sem teste automático possível (ex.: ecrã de consentimento da Google) | descrição do PR | passos de teste manual claros |

Regras:
- Dados de teste sempre **fictícios** (nada de nomes, emails, NIF ou valores reais do utilizador).
- Os testes não usam a internet: tudo o que for externo é simulado (`page.route`, fakes).
- Corrige bugs com um teste que os reproduz primeiro.

## 4. Verificações padrão (obrigatório)

```bash
bash tests/run.sh origin/main
```

Corre, por esta ordem:
1. sintaxe de todos os `.js` da raiz (`node --check`);
2. service worker: ficheiros do `APP_SHELL` existem, a versão é igual em `sw.js`, `app.js` e `index.html`, e subiu se algum ficheiro da app mudou;
3. função drive: `deno check`, `deno lint` e `deno test`;
4. `tests/excel.test.js`: modelos abrem, escrita de compras/vendas/despesas/combustíveis;
5. `tests/app.e2e.js`: arranque sem erros nem bloqueios da CSP, todos os separadores, ligar a Drive e escolher pasta, estrutura por defeito criada uma só vez, compras e vendas gravadas e relidas;
6. `tests/versao.e2e.js`: um `index.html` antigo com um `app.js` novo recarrega uma vez e, se continuar antigo, mostra um aviso em vez de erros;
7. aviso se o código mudou e o README não.

Tem de terminar em `TUDO OK`. Um AVISO de documentação tem de ser resolvido ou justificado na descrição do PR.

Requisitos: Node 18+ com Playwright e Chromium, Deno 2. Se faltar algum, instala-o; não saltes o passo.

## 5. Abrir o PR

- Ramo a partir do `main` atualizado; nunca diretamente no `main`.
- Repositório: `barrosoj/nuvanea`.
- Título curto em português, a dizer o que muda para o utilizador.
- Descrição com estas secções:

```markdown
## O que muda
(para quem usa a app; depois, em pormenor técnico)

## Documentação
(o que foi atualizado: README, privacidade, schema, comentários; ou porque não foi preciso)

## Testes
- Novos/alterados: (lista)
- `bash tests/run.sh origin/main`: TUDO OK (N verificações)
- Teste manual: (só se houver algo que não dá para automatizar)

## Configuração necessária
(SQL a correr, segredos, deploy da função, definições na Google/Supabase; ou "Nenhuma")
```

Depois de abrir, dá ao utilizador o link do PR e o que ele tem de fazer (merge, configuração).
