# Planos do Orolon Caixinhas

O que vem depois da 2.0. O núcleo continua grátis, offline, sem conta e sem anúncios: nenhuma função do app é ou será paga.

## Onde o app está (19/11/2026)

A **2.0 "Noite Orologia"** reúne o visual novo, a tela de Gráficos, o uso no computador, 14 temas e o widget do Android (veja o [histórico](CHANGELOG.md)). Com ela, o que falta para lançar não é função, é publicação.

## Próximos passos

1. **Google Play, teste fechado.** O app ainda não foi criado no Play Console. Conta pessoal nova: 12 testadores inscritos por 14 dias seguidos antes de pedir a produção (foi a regra no Orolon Player; **a confirmar** na Central de Ajuda do Play Console). A ficha, as respostas do Console e as imagens estão em [`loja/`](loja/); o `.aab` sai pelo workflow "App Android (loja)" (veja [ANDROID.md](ANDROID.md)). Vale começar a juntar testadores cedo, inclusive em comunidades de desenvolvedores.
2. **Barras do sistema no Android.** Aplicado na 2.0 do mesmo jeito que no Orolon Player 1.26.6 (o app desenha de ponta a ponta, para não sobrar faixa vazia em cima e embaixo). **A confirmar** nos celulares: o do Jo-ah e o Galaxy S20 FE de um testador.
3. **O que só o celular prova:** a notificação chegando na hora, a planilha exportada abrindo, restaurar um backup da pasta, o widget no tamanho 2x1 e se o visual pesa ou esquenta em celulares mais simples.
4. **Pequenos acertos adiados:**
   - ao trocar a pasta do backup no Android, devolver a permissão da pasta antiga;
   - conferir, com dois aparelhos na mesma pasta, que cada um só apaga as próprias cópias (só dá para provar no app instalado);
   - Esc fora do Início usa `history.back()`: numa aba aberta direto em `#mes` vinda de outra página, o Esc sai do app;
   - `color-mix()` não tem cor de reserva: em WebView abaixo da 111 os cartões ficam sem fundo (o texto continua legível). Só a folha de lançar e o aviso curto já têm reserva (um `@supports not` com fundo simples); o resto não;
   - vários testes de movimento dependem de esperas fixas (podem falhar num computador lento);
   - a marca `.teste` do APK de teste e a limpeza das cópias por aparelho são feitas no Java: só o aparelho prova;
   - pasta do backup no PC que não responde (rede fora do ar) deixa a escolha da subpasta pendurada: nada é gravado e a tela não avisa; trocar de pasta ou parar resolve;
   - no Android, se a pasta "Orolon Caixinhas" for recriada com outro nome, a tela mostra o nome antigo até a pasta ser escolhida de novo.

5. **Conferência de fatura e interface mais clara** (pedido do Jo-ah em 01/12/2026, depois de conferir as faturas do cartão no app). Desenho em [`docs/superpowers/specs/2026-12-01-conferencia-de-fatura-design.md`](docs/superpowers/specs/2026-12-01-conferencia-de-fatura-design.md):
   - **setas de mês no Início** (a virada para dezembro passou despercebida: fez falta);
   - cadastrar parcelado em andamento como **"parcela atual N de M"**, do jeito que o banco mostra;
   - desestimular o **"Terceiros" genérico** em "De quem é" (escondeu dois parcelados de uma pessoa);
   - campo **"valor no banco hoje"** na fatura aberta, mostrando a diferença;
   - assinatura com **dia da cobrança** e cada item da fatura aberta com **"já apareceu no banco"**, marcado na mão (opção B escolhida).

6. **Limite da caixinha por mês fácil de achar** (pedido do Jo-ah em 01/12/2026: mudar o limite de um mês só foi uma dificuldade). A função já existe em **Mês › Ajustar limites › "Só este mês"**, mas fica numa seção fechada e ninguém acha. Ideias:
   - tocar numa caixinha (no Início ou no Mês) abre um atalho "mudar o limite deste mês";
   - no Mês, mostrar de forma visível quando o mês tem limites próprios ("limites ajustados neste mês") e o caminho para voltar ao padrão;
   - em Ajustes › Caixinhas, uma linha dizendo que lá fica o limite padrão e que cada mês pode ter o seu.

7. **Botões do backup mais claros** (pedido do Jo-ah em 01/12/2026):
   - **No celular, "Enviar backup" abre o compartilhar do aparelho com o arquivo.** Hoje isso já acontece, mas o botão se chama "Exportar backup (.json)" e o "Enviar backup" fica escondido no app. Juntar num botão só, com o nome "Enviar backup".
   - **No PC, o Jo-ah queria um .json na área de transferência**, para colar como arquivo. O navegador não deixa um site pôr arquivo na área de transferência, só texto e imagem (**a confirmar** se algo mudou). O que dá hoje: "Copiar backup" copia o texto, "Exportar" baixa o .json, e "Enviar backup" abre o compartilhar do Windows quando o navegador permite. Alternativa a estudar: depois de baixar, mostrar onde o arquivo foi parar.
8. **Menos idas e vindas entre telas** (01/12/2026): ao conferir as faturas, foi preciso passar por muitas telas. Ideia geral, a detalhar: o que se confere junto (fatura, assinaturas, quem te deve) devia estar a um toque, sem trocar de aba várias vezes.
9. **Pagar a fatura e ver o dinheiro na conta** (pedido do Jo-ah em 03/12/2026, ao pagar a fatura do cartão). Desenho em [`docs/superpowers/specs/2026-12-03-pagar-fatura-e-saldo-na-conta-design.md`](docs/superpowers/specs/2026-12-03-pagar-fatura-e-saldo-na-conta-design.md):
   - botão **"Registrar pagamento"** na fatura: anota valor e data, **não conta como gasto** (as compras já estão nas caixinhas) e marca a fatura como paga em "A vencer";
   - linha **"na conta ≈ R$ X"** no Início, separada do "sobram" do plano, com o que falta receber de terceiros;
   - **Conferir com o saldo real** passa a descontar as faturas pagas (hoje acusa "Faltam" do tamanho da fatura);
   - Início mais limpo: fatura num cartão só, ritmo sem os gastos fixos (no dia 3 dizia "R$ 1.813 acima do ritmo"), caixinhas mais acima e gráfico de 6 meses só em Gráficos.

## Ideias

- **Mais tamanhos de widget**, como um que mostra as caixinhas.
- Ideias que surgirem no teste fechado entram aqui.

## Apoiador (só planejamento)

Nada disto existe no app, e nada aparece nele até existir de verdade. É o registro do que foi combinado para um dia:

- **Mensal ou vitalício** (decidido em 01/12/2026): apoio mensal para quem quer ajudar sempre, ou uma compra única vitalícia para quem não assina nada. Quem não apoiar continua com o app inteiro.
- **Só cosméticos:** temas extras, pacotes de ícones para as caixinhas, ícones alternativos para o app e estilos de widget.
- **Nunca função.** Nenhuma conta, gráfico, calculadora, backup ou lembrete fica atrás da compra.
- **Nunca tirar o que já é livre.** Os 14 temas da 2.0 e tudo o que existe hoje continuam livres.
- O mesmo modelo do Orolon Player, para os dois apps andarem juntos.
- Como vender (pela Google Play ou liberando para quem apoia pelo GitHub Sponsors) ainda está em aberto. Vender pela Play numa conta pessoal pode deixar o endereço do desenvolvedor público na loja: **a confirmar** nas regras de perfil de pagamentos do Play Console.

## O que não fazer

- Anúncios, conta, ou cobrar por qualquer função (o apoio mensal só libera cosmético).
- Ligar o app ao banco ou a qualquer servidor: os dados ficam no aparelho.
- Pedir número, validade ou código de cartão.
- Travar função atrás de pagamento.
