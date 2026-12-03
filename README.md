# Nuvanea — despesas pessoais e profissionais

Uma aplicação simples para acompanhar despesas e organizar tarefas, reuniões e projetos. Abre no computador ou telemóvel e pode continuar a ser usada sem ligação à internet.

**Abrir a aplicação:** https://nuvanea.com/

## Funcionalidades

- **Despesas:** regista data, valor, categoria, fornecedor, descrição e cliente. Consulta totais por categoria e por dia, mês a mês, e exporta as despesas mensais em CSV.
- **Faturas por código QR:** em "Fotografar fatura", a app lê o código QR das faturas portuguesas e preenche data, valor e descrição; guarda o NIF do vendedor, o número do documento, o ATCUD e o IVA, avisa se a fatura já foi registada e inclui estes dados na exportação CSV. Tudo é lido no próprio dispositivo, sem internet; sem QR legível, usa a leitura de texto do talão.
- **Plano de visitas:** no Início, escolhe os clientes a visitar em cada dia (na lista ou no mapa), otimiza a ordem pela estrada a partir da tua localização (vês os km e o tempo de condução entre visitas), abre a rota no Google Maps ou segue visita a visita no Waze ("Próxima visita no Waze" ou ➤ em cada cliente), e marca cada visita como feita. Cada visita fica nas Reuniões, onde escreves as notas. As distâncias pela estrada vêm do serviço de rotas do OpenStreetMap (OSRM), ao qual só são enviadas as coordenadas das visitas; sem ligação, a app usa distâncias em linha reta.
- **Agenda no Início:** os próximos 7 dias numa só lista — reuniões (com hora), visitas do plano, prazos de tarefas e etapas de projetos — com os prazos em atraso no topo, navegação por semana e "+" em cada dia para marcar uma reunião.
- **Resumo antes da visita:** em cada visita do plano (botão ☰), ou sozinho quando chegas a menos de ~300 m do cliente com a app aberta, mostra o último contacto, as notas das últimas visitas e reuniões e os temas em aberto: ações de reuniões por fazer, tarefas (atrasadas primeiro) e projetos ativos com a próxima etapa.
- **Compras e vendas:** no Início vês, mês a mês, o valor de venda e as compras por marca, lidos dos Excel da tua Google Drive. Para registar ou alterar os valores de um mês do ano atual, abre a página **Compras e vendas** ("+ Registar valor de venda", "+ Registar compras" ou tocando no valor de uma marca): tem o valor de venda do mês e um campo por marca, podes juntar marcas novas e, ao carregar em **Gravar**, a app grava tudo de uma vez nesses Excel.
- **Despesas no Excel:** as despesas são gravadas automaticamente no mapa `Despesas AAAA.xlsx` e os abastecimentos com cartão de frota em `Combustiveis AAAA-MM.xlsx`, na pasta Despesas da tua Google Drive.
- **Tarefas:** organiza tarefas por estado, prioridade, cliente e prazo.
- **Reuniões:** guarda preparação, notas, resumo e ações a acompanhar.
- **Projetos:** acompanha estado, descrição e documentos anexados.
- **Clientes:** cria clientes e associa-os a tarefas, reuniões, projetos e despesas.
- **Sincronização entre dispositivos:** inicia sessão com Google para guardar os dados na nuvem e aceder aos mesmos dados noutro dispositivo. As alterações sincronizam quando há ligação; também podes usar **Sincronizar agora**.
- **Modo offline:** as alterações ficam guardadas no dispositivo e sincronizam quando a ligação regressar.
- **Cópias de segurança:** usa **Exportar cópia** e **Importar cópia** para guardar ou transferir os dados manualmente.
- **Privacidade por conta:** cada conta Google tem os seus próprios dados; duas contas diferentes não partilham despesas, tarefas ou projetos.
- **Sessão:** a aplicação pede nova autenticação após duas horas neste dispositivo.

## Usar no telemóvel

Abre o endereço acima no navegador e inicia sessão com a tua conta Google. Para acesso rápido, adiciona a aplicação ao ecrã principal através do menu **Partilhar** no iPhone/iPad ou do menu do navegador no Android.

## Notas importantes

- Os documentos anexados a projetos ficam guardados apenas no dispositivo onde foram adicionados; não são sincronizados nem incluídos nas cópias de segurança.
- A aplicação necessita de internet para iniciar sessão e sincronizar. Sem ligação, podes continuar a usar os dados locais que já estão nesse dispositivo.
- A sessão de duas horas é controlada pela aplicação neste dispositivo. A aplicação não substitui aconselhamento contabilístico ou fiscal.

## Google Drive (configuração, uma vez)

Cada utilizador liga a **sua própria** Google Drive e escolhe uma pasta (botão **Google Drive** na conta, ou o aviso no Início). É nessa pasta que a app lê as Compras e Vendas e grava as Despesas em Excel. O navegador nunca recebe um token do Google: a app fala com a função `drive` do Supabase (`supabase/functions/drive`), que guarda o token de cada utilizador **encriptado** na tabela `drive_links` (sem acesso a partir do navegador) e só mexe na pasta escolhida por esse utilizador e nas suas subpastas.

Ao ligar a pasta, a app cria o que faltar: as subpastas **Compras**, **Vendas** e **Despesas**, com os Excel modelo em branco da pasta `modelos/` (`Compras.xlsx`, `Vendas.xlsx`, `Despesas.xlsx`, `Combustiveis.xlsx`). O que já existe nunca é alterado. Os modelos são gerados por `python3 scripts/make-modelos.py modelos`.

Na página **Compras e vendas** (aberta a partir do Início) dá para registar compras (por marca) e o valor de venda de cada mês do ano atual: a app grava cada valor na célula certa do Excel da pasta Compras ou Vendas (uma marca nova ganha uma linha nova) e mantém o resto do ficheiro igual. Os Excel têm de ser `.xlsx` (não Google Sheets nativos).

Configuração do servidor (uma vez, para todos os utilizadores):

1. **Base de dados:** corre outra vez `supabase/schema.sql` no SQL Editor do Supabase (cria a tabela `drive_links`).
2. **Google Cloud:** no projeto com a Drive API ativa, cria um cliente OAuth do tipo **"Aplicação Web"** com o URI de redirecionamento `https://koqetdjtgecjpmckzeld.supabase.co/functions/v1/drive/callback`.
3. **Ecrã de consentimento:** preenche o Branding (`https://nuvanea.com/`, política `https://nuvanea.com/privacy.html`, domínio autorizado `nuvanea.com`) e **publica a app**. Em "Testing" só entram os utilizadores de teste e os tokens expiram ao fim de 7 dias. O acesso total à Drive é um âmbito "restrito": sem verificação da Google, a app funciona para até 100 utilizadores com o aviso "app não verificada".
4. **Segredos da função** (Supabase → Edge Functions → Secrets):
   - `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` do cliente do passo 2;
   - `DRIVE_TOKEN_KEY`: um texto aleatório longo (por exemplo, o resultado de `openssl rand -base64 48`). Encripta os tokens: se o mudares, todos os utilizadores têm de voltar a ligar a Drive;
   - `ALLOWED_EMAILS`: as contas da app que podem usar a Drive, separadas por vírgulas, ou `*` para todas.
   - Opcional: `ALLOWED_ORIGINS`.
5. **Publicar:** `supabase functions deploy drive --no-verify-jwt` (o regresso do Google chega sem sessão; todas as outras operações verificam a sessão na própria função).
6. **Limpeza:** no cliente OAuth antigo, remove `https://nuvanea.com/drive-auth.html` (a página já não existe).

Testes da função: `deno test --allow-env supabase/functions/drive/index.test.ts`.

## Testes

Antes de cada pull request corre as verificações padrão (sintaxe, versões e service worker, função `drive`, leitura/escrita de Excel, a app no navegador com uma Google Drive simulada, e a atualização da app com ficheiros de versões diferentes):

```bash
bash tests/run.sh origin/main
```

Precisa de Node 18+ com Playwright (`npm install --no-save playwright && npx playwright install chromium`) e de [Deno](https://deno.com) 2. Tem de terminar em `TUDO OK`. As regras para abrir um PR (documentação e testes obrigatórios) estão na skill `.claude/skills/abrir-pr/SKILL.md`, que o Claude Code segue automaticamente.
