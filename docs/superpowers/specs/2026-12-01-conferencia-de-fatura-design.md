# Orolon Caixinhas: conferência de fatura e interface mais clara

Desenho curto, combinado com o Jo-ah em 01/12/2026. **Ainda não implementado**: é o registro para uma próxima versão.

## Por que
Em 01/12/2026 o Jo-ah conferiu no app as faturas de dezembro e janeiro do cartão. As contas bateram no centavo, mas só depois de várias contas feitas na mão. Cada tropeço abaixo é um lugar em que o app poderia ter feito o trabalho sozinho.

## O que travou (e o que fazer)

1. **A virada do mês passou despercebida.** O Início abriu em dezembro e ele achou que os dados de novembro tinham sumido.
   → **Setas de mês no Início**, iguais às do Mês e dos Gráficos, com o nome do mês bem visível.

2. **Parcelado já em andamento.** O banco mostra "parcela 7/10" e o app pede a "primeira fatura", então foi preciso fazer a conta de trás para frente.
   → Ao cadastrar ou editar uma compra parcelada, aceitar **"parcela atual N de M nesta fatura"** como alternativa à primeira fatura. O app calcula o início sozinho.

3. **"Compra de terceiros" genérica escondeu dois parcelados de uma pessoa.** Estavam como 1x de "Terceiros" e na verdade eram 10x e 11x dela. O app achava que acabavam em dezembro e errava as faturas de fevereiro a abril.
   → Em "De quem é", deixar mais fácil escolher ou criar a pessoa e desestimular o "Terceiros" genérico, por exemplo com um aviso curto quando ele for usado.

4. **Conferir com o banco foi feito na mão.** A diferença entre o app e o banco foi calculada fora do app.
   → Na fatura aberta, um campo **"valor no banco hoje"** que mostra a diferença para o total do app.

5. **Assinatura não tem dia de cobrança.** Hoje ela só tem o mês de início, então:
   - o app conta Netflix e Claude Pro na fatura aberta antes de o banco cobrar;
   - não sabe que uma cobrança no dia do fechamento (o Discord do dia 29) vai para a fatura seguinte.

   → A assinatura ganha um **"dia da cobrança"**, opcional. Com ele, o app escolhe a fatura certa (cobrança no dia do fechamento ou depois vai para a próxima) e mostra o que **já foi cobrado** e o que **ainda é previsto**.

## Cobrado × previsto: abordagens

1. **A. Automático pela data.** Até o dia da cobrança a assinatura é "prevista"; depois, "cobrada". Não exige nada da pessoa, mas erra quando o banco atrasa a cobrança (fim de semana, como o Discord num domingo).
2. **B. Marcar na mão (escolhida pelo Jo-ah).** Cada item da fatura aberta tem um "já apareceu no banco". O topo mostra "já no banco R$ X · previsto até o fechamento R$ Y". É sempre exato, ao custo de marcar os itens.
3. **C. A + campo de conferência.** Automático pela data, e o campo do item 4 aponta quais itens previstos explicam a diferença. Foi a sugestão do Claude; fica registrada como alternativa.

O dia da cobrança continua útil na B: decide a fatura certa e pode deixar pré-marcado o que já passou do dia, para a pessoa só confirmar. Isso fica para quem construir decidir.

## Metas
- O total do app bater com o número que o banco mostra hoje, não só no fechamento.
- Cadastrar o que aparece na fatura do banco do jeito que ela mostra ("7/10", "dia 15").

## Não metas
- Ler a fatura do banco automaticamente ou ligar o app ao banco. Tudo continua manual, offline e no aparelho, como manda o [ROADMAP](../../../ROADMAP.md).

## Antimetas
- Exigir marcação para o app funcionar: sem marcar nada, ele se comporta como hoje.
- Tela de cartão mais carregada para quem não usa assinaturas.

## Fica para quem construir
- Onde guardar a marcação (por item e por mês de fatura), o layout das marcas e do campo de conferência, e o texto exato dos avisos.
- Migração: compras e assinaturas antigas, sem dia de cobrança, funcionam como hoje.
