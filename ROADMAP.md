# Planos do Orolon Caixinhas

O que vem depois da 2.0. O núcleo continua grátis, offline, sem conta e sem anúncios: nenhuma função do app é ou será paga.

## Onde o app está (08/12/2026)

A **2.5 "Acertos"** fecha os pedidos que ficaram da conferência das faturas: parcela atual "N de M", dia da cobrança da assinatura, aviso sobre nomes como "Terceiros", limite só do mês à vista no Mês, a tela da renda que não perde o digitado e cores em celulares antigos (itens 4, 5 e 6 abaixo). A **2.4 "Mais claro"** arruma a interface de todas as abas: o Cartão em camadas, com a conferência da fatura com o banco; o Mês com Resumo, Lançamentos e Gráficos; as metas com folha de detalhe (itens 5, 6 e 8 abaixo, a parte de interface). A **2.3 "Renda e fatias"** acrescenta o modo opcional de dividir a renda em fatias por caixinha (item 10 abaixo, feito). A **2.2 "Contas do mês"** põe o cartão dentro das caixinhas e cria as contas do mês com "na conta" (item 9 abaixo, feito). A **2.0 "Noite Orologia"** reúne o visual novo, a tela de Gráficos, o uso no computador, 14 temas e o widget do Android (veja o [histórico](CHANGELOG.md)). Com ela, o que falta para lançar não é função, é publicação.

## Próximos passos

1. **Google Play.** A 2.1 foi enviada pelo Jo-ah (01/12/2026); a 2.4 é a próxima a ir (notas da versão prontas, `versionCode 204000`). Conta pessoal nova: 12 testadores inscritos por 14 dias seguidos antes de pedir a produção (foi a regra no Orolon Player; **a confirmar** na Central de Ajuda do Play Console). A ficha, as respostas do Console e as imagens estão em [`loja/`](loja/); o `.aab` sai pelo workflow "App Android (loja)" (veja [ANDROID.md](ANDROID.md)). Vale começar a juntar testadores cedo, inclusive em comunidades de desenvolvedores.
2. **Barras do sistema no Android.** Aplicado na 2.0 do mesmo jeito que no Orolon Player 1.26.6 (o app desenha de ponta a ponta, para não sobrar faixa vazia em cima e embaixo). **A confirmar** nos celulares: o do Jo-ah e o Galaxy S20 FE de um testador.
3. **O que só o celular prova:** a notificação chegando na hora, a planilha exportada abrindo, restaurar um backup da pasta, o widget no tamanho 2x1 e se o visual pesa ou esquenta em celulares mais simples.
4. **Pequenos acertos adiados:**
   - ao trocar a pasta do backup no Android, devolver a permissão da pasta antiga;
   - conferir, com dois aparelhos na mesma pasta, que cada um só apaga as próprias cópias (só dá para provar no app instalado);
   - Esc fora do Início usa `history.back()`: numa aba aberta direto em `#mes` vinda de outra página, o Esc sai do app;
   - **feito na 2.5:** `color-mix()` ganhou cor de reserva (WebView abaixo da 111). Falta ver num celular antigo de verdade;
   - vários testes de movimento dependem de esperas fixas (podem falhar num computador lento);
   - a marca `.teste` do APK de teste e a limpeza das cópias por aparelho são feitas no Java: só o aparelho prova;
   - pasta do backup no PC que não responde (rede fora do ar) deixa a escolha da subpasta pendurada: nada é gravado e a tela não avisa; trocar de pasta ou parar resolve;
   - no Android, se a pasta "Orolon Caixinhas" for recriada com outro nome, a tela mostra o nome antigo até a pasta ser escolhida de novo;
   - **da 2.3 (renda dividida):**
     - com "Padrão" marcado, a prévia de "Sem caixinha"/"Faltam" usa as contas fixas do mês visto;
     - a marca "nova" olha só as fatias padrão; mês só com renda própria não mostra "Voltar ao padrão" no painel da caixinha;
     - religar a renda apaga sem aviso os ajustes "só este mês" de meses futuros de quando ela esteve ligada antes;
     - repetir a apresentação e tirar uma caixinha deixa a fatia dela guardada (não entra na conta);
     - o aviso "Entrou a mais" pode ser lido de novo pelo leitor de tela a cada atualização; falta conferir o Início e o aviso no tema claro;
     - ao ligar a renda pela tela de limites sem limites digitados, as fatias vêm com 0% (na apresentação elas se dividem por igual);
     - com muitos fixos e gastos, a conta das contas fixas se repete várias vezes por tela (hoje não pesa).

5. **Conferência de fatura e interface mais clara** (pedido do Jo-ah em 01/12/2026, depois de conferir as faturas do cartão no app). Desenho em [`docs/desenhos/2026-12-01-conferencia-de-fatura-design.md`](docs/desenhos/2026-12-01-conferencia-de-fatura-design.md):
   - **setas de mês no Início** (a virada para dezembro passou despercebida: fez falta);
   - cadastrar parcelado em andamento como **"parcela atual N de M"**, do jeito que o banco mostra;
   - desestimular o **"Terceiros" genérico** em "De quem é" (escondeu dois parcelados de uma pessoa);
   - campo **"valor no banco hoje"** na fatura aberta, mostrando a diferença;
   - assinatura com **dia da cobrança** e cada item da fatura aberta com **"já apareceu no banco"**, marcado na mão (opção B escolhida).

   **FEITO na 2.4 (05/12/2026), a parte de interface:** "Conferir com o banco" em cada cartão, com uma caixa de marcar por compra ("já apareceu no banco"), o "valor no banco hoje" com a diferença e o resumo "Conferido" à vista ao rolar; as marcas ficam guardadas por cartão e mês. As setas de mês no Início já tinham entrado na 2.2. **FEITO na 2.5 (08/12/2026), o resto:** "Parcela atual" ao lançar um parcelado que já está andando, o dia da cobrança da assinatura (anotação) e o aviso ao escolher um nome como "Terceiros" em "De quem é" (e a sugestão de renomear em Pessoas).

6. **Limite da caixinha por mês fácil de achar** (pedido do Jo-ah em 01/12/2026: mudar o limite de um mês só foi uma dificuldade). A função já existe em **Mês › Ajustar limites › "Só este mês"**, mas fica numa seção fechada e ninguém acha. Ideias:
   - tocar numa caixinha (no Início ou no Mês) abre um atalho "mudar o limite deste mês";
   - no Mês, mostrar de forma visível quando o mês tem limites próprios ("limites ajustados neste mês") e o caminho para voltar ao padrão;
   - em Ajustes › Caixinhas, uma linha dizendo que lá fica o limite padrão e que cada mês pode ter o seu.

   **FEITO em parte:** tocar numa caixinha (Início ou Mês) mostra o que pesou nela e muda o limite só daquele mês (2.2); na 2.4 o Mês ficou mais curto (Resumo, Lançamentos e Gráficos), com as ferramentas recolhidas no fim do Resumo. **FEITO na 2.5:** o Mês avisa quando o mês tem limite (ou renda e fatias) só dele, com "Voltar ao padrão", e Ajustes › Caixinhas explica o padrão e o caminho para mudar só um mês.

7. **Botões do backup mais claros** (pedido do Jo-ah em 01/12/2026). **FEITO na 2.2:** no celular, um botão só, "Enviar backup". Continua em aberto a parte do PC:
   - **No celular, "Enviar backup" abre o compartilhar do aparelho com o arquivo.** Hoje isso já acontece, mas o botão se chama "Exportar backup (.json)" e o "Enviar backup" fica escondido no app. Juntar num botão só, com o nome "Enviar backup".
   - **No PC, o Jo-ah queria um .json na área de transferência**, para colar como arquivo. O navegador não deixa um site pôr arquivo na área de transferência, só texto e imagem (**a confirmar** se algo mudou). O que dá hoje: "Copiar backup" copia o texto, "Exportar" baixa o .json, e "Enviar backup" abre o compartilhar do Windows quando o navegador permite. Alternativa a estudar: depois de baixar, mostrar onde o arquivo foi parar.
8. **Menos idas e vindas entre telas** (01/12/2026): ao conferir as faturas, foi preciso passar por muitas telas. Ideia geral, a detalhar: o que se confere junto (fatura, assinaturas, quem te deve) devia estar a um toque, sem trocar de aba várias vezes.

   **FEITO na 2.4 (05/12/2026):** no Cartão, a fatura fica no topo e cada compra abre uma folha de detalhe (editar, encerrar, apagar); parcelas, assinaturas, quem te deve, próximas faturas, pessoas e cartões ficam em "Mais do cartão", na mesma aba; com mais de um cartão, dá para ver um só. Os Gráficos entraram no Mês (o Jo-ah não os achava), as metas abrem uma folha de detalhe e o "Arrumar" virou uma linha curta. **Fica para depois:** um painel lateral no computador (hoje a folha serve também lá).
9. **FEITO na 2.2 (03/12/2026): contas do mês, cartão dentro das caixinhas e Início mais claro** (pedido do Jo-ah em 03/12/2026). Desenho em [`docs/desenhos/2026-12-03-caixinhas-2.2-contas-do-mes-design.md`](docs/desenhos/2026-12-03-caixinhas-2.2-contas-do-mes-design.md):
   - a sua parte de cada parcela e assinatura pesa na caixinha **no mês em que a fatura vence** (hoje as compras do cartão não entram em caixinha nenhuma);
   - um lugar só para lançar no crédito (a folha de lançar), assinaturas e parcelas em listas próprias, com "acaba em";
   - **Contas do mês** (fatura e fixos) com a pagar, paga e "considerada paga" com aviso;
   - linha **"na conta"** no Início, com o saldo passando de um mês para o outro, e o "Conferir com o saldo real" descontando o que foi pago;
   - setas de mês no Início, limite do mês ao tocar na caixinha, ritmo só com o dia a dia e o backup num botão só (itens 6 e 7 e parte do 5 e do 8).
   Dos itens 5 a 8 entraram as setas de mês, o limite do mês ao tocar na caixinha e o botão único de backup. A conferência de fatura ("já apareceu no banco" e "valor no banco hoje") entrou na 2.4; parcela "N de M", dia da cobrança e o aviso sobre o "Terceiros" continuam no item 5.

10. **FEITO na 2.3 (03/12/2026): dividir a renda em fatias** (opcional). Informa a renda, as contas fixas saem primeiro, o resto vira fatias em porcentagem por caixinha, com "Sem caixinha", ajuste "só este mês", aviso quando entra mais que a renda e pergunta da renda na apresentação inicial. Meses passados e limites digitados não mudam.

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
