# Início mais simples — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o Início mostra um número principal ("Saldo do mês"), as caixinhas e uma linha de próximas contas; o resto vai para o Mês, Gráficos e Metas, sem mudar nenhuma conta nem dado.

**Architecture:** tudo no `index.html` (PWA de um arquivo, IIFE). As contas do mês passam do `#inContas` (Início) para um `#mesContas` no Mês, com a mesma função de desenho; o Início ganha `#inProx` (linha curta). `montarInicio` perde selos, fatos e fita; `COLUNAS`/`ORDEM_CEL` encolhem. Versão continua 2.3.0 (entra na 2.3, ainda não juntada).

**Tech Stack:** HTML/CSS/JS sem bibliotecas; testes `node testes/rodar.mjs` (Chrome sem janela).

**Spec:** `docs/superpowers/specs/2026-12-04-caixinhas-inicio-simples-design.md`

## Global Constraints

- Nenhum dado muda e nenhuma conta muda (`resumoMes`, `planoRenda`, `naConta`, `contasDoMes` intocados).
- Nenhuma função some: tudo o que sai do Início fica acessível em outro lugar.
- Testes que olhavam o Início são **movidos** para o novo lugar (mesma asserção), nunca apagados; o teste de ordem/colunas do Início é reescrito para a ordem nova.
- Com a renda dividida desligada, o Início segue a mesma regra (rótulo "Saldo do mês", total = `R.limite`).
- Textos em português; nomes CSS novos com prefixo `n-` (procurar antes de criar); `index.html` em CRLF (editar com a ferramenta de edição); commits em nome do Jo-ah, sem menção a ferramentas.
- Cabe em 320 px; conferir também PC (1280) e os temas claro e escuro.

## Review Focus

1. Os caminhos que levam às contas (aviso "considerada paga", `pag-*`, A vencer, foco depois de marcar pago ~4303/~4602) agora precisam abrir o Mês e rolar até `#mesContas` com o destaque — testar o toque na linha `#inProx` e o destaque.
2. A `chave` que decide refazer o Início (`renderInicio`) não pode seguir dependendo do que saiu (fita, fatos), nem deixar de refazer quando o saldo ou as próximas contas mudam.
3. Valores grandes (R$ 100.000,00) e o rótulo "Saldo do mês" em 320 px sem estouro; mês sem limites ("sem limite") com texto que faz sentido.
4. Atalhos de teclado (1 a 5, N, /) e o botão voltar do Android continuam iguais.
5. Mês sem contas: `#inProx` some (nada de linha vazia) e `#mesContas` some como o `#inContas` sumia.

---

### Task 1: contas do mês e "na conta" no Mês; linha curta no Início

**Files:** `index.html` (HTML ~1024 e ~1213; render das contas ~5660; `inNaConta` ~5487 e ~5773; ações ~4296-4305, ~4602; CSS `#inContas` ~644), `testes/rodar.mjs`.

**Interfaces:**
- Produces: `#mesContas` (lista completa, mesma marcação e `data-id` do antigo `#inContas`), logo depois de `#mesResumo`; `#mesNaConta` (linha "na conta ≈ … · depois das contas ≈ …" com o `?` `naconta`) dentro do resumo do Mês; `#inProx` no Início.
- `#inProx`: até 2 contas **a pagar** do mês do Início, por vencimento, no formato "Nome · dia D · R$ X", mais "N para conferir" quando houver consideradas pagas novas; tudo dentro de um botão/link `data-go="mes"` que, ao tocar, abre o Mês e rola até `#mesContas`. Sem contas a pagar nem a conferir: `hidden`.

- [ ] **Passo 1: testes que falham**
  - Renomear nos testes `#inContas` → `#mesContas` (asserções iguais; onde o teste toca, navegar antes ao Mês).
  - `"2.3: Início mostra as próximas contas"`: mês com fatura e um fixo a pagar → `#inProx` contém os dois nomes e valores; tocar → `location.hash` é `#mes` e `#mesContas` está visível.
  - `"2.3: Início sem contas não mostra a linha"`: sem contas → `#inProx` oculto.
  - `"2.3: na conta fica no Mês"`: o que o teste antigo do `inNaConta` conferia passa para `#mesNaConta`; `#inNaConta` não existe.
- [ ] **Passo 2:** ver falhar (`node testes/rodar.mjs "conta"` e `"2.3:"`).
- [ ] **Passo 3:** mover; ajustar destaque/foco (`UI.destaque`, ~4303, ~4602) para `#mesContas` e para abrir o Mês.
- [ ] **Passo 4:** `"2.3:"`, os de contas, e a suíte inteira sem FALHA.
- [ ] **Passo 5:** commit "2.3: contas do mês no Mês e linha curta no Início".

### Task 2: Início enxuto

**Files:** `index.html` (`montarInicio` ~5464, `desenharInicio` ~5514, `renderInicio` ~5736, HTML ~1015-1034, `COLUNAS`/`ORDEM_CEL` ~5382, `planoInicio` ~5459, `renderMes`/`#mesResumo`), `testes/rodar.mjs`.

**Interfaces:**
- Consumes: `#inProx`, `#mesContas` (Task 1).
- Início fica com: `#inGuia`, `#inOnb`, `#inBanner` (aviso de backup compacto: uma linha + botão), setas de mês, `#inResumo`, `#inArrumar`, `#inCx`, `#inProx`, e no fim uma linha de links (Registrar entrada · Gastos fixos · Calculadoras · Como usar), ao lado da de "Apoie · Temas".
- `#inResumo`: rótulo **"Saldo do mês"** acima do valor (`#inSobra`), linha "de R$ {R.limite} · R$ {por dia} por dia" (o "por dia" segue a regra de hoje), arco. Saem: `#chipRitmo`, `#chipDias`, `.n-fatos`, a fita `#inPlano`.
- Saem do Início: `#inRitmo` (o ritmo continua em Gráficos), `#inMetas` (aba Metas), `#inUltimos` (lista do Mês), o bloco `.atalhos`.
- A fita da renda (`planoInicio`) passa para o resumo do Mês (`#mesResumo`), com o mesmo id `inPlano` renomeado para `mesPlano`.
- `COLUNAS = { esq: ['inResumo', 'inProx'], dir: ['inArrumar', 'inCx'] }`; `ORDEM_CEL = ['inResumo', 'inArrumar', 'inCx', 'inProx']`.

- [ ] **Passo 1: testes que falham**
  - Reescrever o teste de ordem/colunas do Início (~2252-2270) para as listas acima.
  - `"2.3: Início enxuto"`: `#inResumo` contém "Saldo do mês"; não existem `#chipRitmo`, `#inRitmo`, `#inMetas`, `#inUltimos`, `.n-fatos`, `#inPlano` no `#v-inicio`; a linha de links tem os quatro destinos.
  - Mover os testes de `inRitmo` para Gráficos, de `inMetas` para a aba Metas, de `inUltimos` para a lista do Mês e de `inPlano` para `#mesPlano` (mesmas asserções no lugar novo).
  - `"2.3: saldo com valor grande cabe"`: limite 100000 → `#inResumo` sem rolagem horizontal em 320 px.
- [ ] **Passo 2:** ver falhar.
- [ ] **Passo 3:** implementar; a `chave` do `renderInicio` passa a refletir só o que o Início mostra.
- [ ] **Passo 4:** suíte inteira sem FALHA; prints do Início em 320, 412 e 1280, temas escuro e claro (`23-inicio-simples-*`), e olhar.
- [ ] **Passo 5:** commit "2.3: Início enxuto com o saldo do mês".

### Task 3: textos

**Files:** `index.html` (guia `#v-guia`, `AJUDAS` que citam o ritmo/contas no Início), `CHANGELOG.md` (seção 2.3.0), `README.md` (se descreve o Início).

- [ ] Guia e ajudas dizem onde ficou cada coisa (contas do mês e "na conta" no Mês; ritmo em Gráficos).
- [ ] CHANGELOG 2.3.0: item "Início mais simples: o saldo do mês em destaque, as caixinhas e as próximas contas; o resto foi para o Mês".
- [ ] Suíte inteira sem FALHA; commit "2.3: textos do Início mais simples".
