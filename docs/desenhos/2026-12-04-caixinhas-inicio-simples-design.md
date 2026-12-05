# Orolon Caixinhas: Início mais simples (entra na 2.3)

Combinado com o Jo-ah em 04/12/2026, no teste da 2.3.

## Por que

Ao testar a 2.3 com dados reais, o Jo-ah achou o Início "uma bomba de informações": antes das caixinhas aparecem uns oito números (sobram, por dia, ritmo, dias que faltam, gasto de, renda/contas fixas/sem caixinha, na conta, depois das contas) e, abaixo, contas do mês com aviso, gráfico do ritmo, metas, últimos gastos e atalhos. Ele quer abrir o app e ver **um saldo** que vai diminuindo conforme usa as caixinhas, a fatura e as contas fixas, com as caixinhas logo abaixo.

## O saldo (sem conta nova)

"Saldo do mês" = o dinheiro do mês (a renda configurada; sem a renda dividida, a soma dos limites, como hoje) menos tudo o que já pesou no mês: gastos, contas fixas e a fatura do cartão (a compra no crédito pesa no mês em que a fatura vence, regra da 2.2). É o `R.sobra` que o arco já mostra como "sobram". **A conta não muda; muda a tela.**

## Abordagens

- **Escolhida: arrumar o Início em volta do número que já existe.** Um número principal, as caixinhas e as próximas contas; o resto vai para o Mês ou para um toque.
- Descartadas: um saldo do banco (o "na conta") como número principal: a compra no crédito só cairia ao pagar a fatura e o número pareceria maior do que o dinheiro do mês (o Jo-ah escolheu o saldo do mês); mudar a regra da fatura nas caixinhas: refaria a 2.2 sem atacar o excesso de informação.

## Como fica o Início

```
        ‹  Março  ›
   Saldo do mês
   R$ 1.500,00
   de R$ 3.000,00 · R$ 68 por dia
   (arco/barra que vai esvaziando)

   Caixinhas  (os blocos de hoje)

   Próximas contas: Fatura do cartão dia 10 · R$ 850   (até 2, toque → Mês)
```

- **Fica no Início:** setas de mês; "Saldo do mês" com o valor grande, "de R$ X" (o total do mês) e o valor por dia; o arco; as caixinhas; uma linha curta das próximas contas a pagar (e "N para conferir" quando houver contas consideradas pagas), que leva às contas no Mês; o aviso de backup, mais compacto; a apresentação e o "Arrumar" (aparecem só quando há o que fazer).
- **Sai do Início:**
  - selos de ritmo ("abaixo do ritmo", "faltam N dias") e o gráfico do ritmo → continuam em Gráficos (o "ver gráficos" fica como link);
  - linha "gasto R$ X de R$ Y" e a fita da renda (renda · contas fixas · sem caixinha) → Mês (resumo do mês) e tela de limites;
  - "na conta" e "depois das contas" → Mês, junto do "Conferir com o saldo real";
  - lista completa de Contas do mês (marcar pago, considerada paga, aviso) → Mês;
  - Metas → aba Metas; Últimos gastos → lista do Mês;
  - atalhos (Registrar entrada, Gastos fixos, Calculadoras, Como usar) → uma linha de links discreta no fim, como a de "Apoie · Temas".
- **No computador:** o mesmo conteúdo; a segunda coluna deixa de existir ou fica só com as caixinhas.

## O que não pode acontecer

- Nenhum dado muda; nenhuma conta muda. Tudo o que sai do Início continua acessível em outro lugar (nenhuma função some).
- Marcar uma conta como paga, conferir as consideradas pagas e o "na conta" continuam funcionando, agora no Mês, com os mesmos testes (movidos, não apagados).
- Com a renda dividida desligada, o Início segue a mesma regra (saldo = soma dos limites − o que pesou).

## Deixado para quem constrói

Texto exato dos rótulos, ordem das seções movidas dentro do Mês, desenho da linha de próximas contas, desde que siga os temas e caiba em 320 px.

## A conferir no celular

O Jo-ah abre o app e entende "como estou" sem rolar a tela.
