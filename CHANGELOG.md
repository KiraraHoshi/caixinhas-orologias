# Histórico de versões

## 2.5.0 "Acertos"

Pedidos que ficaram da conferência das faturas e acertos pequenos. Nenhum dado e nenhuma conta mudaram.

### Cartão
- **Parcela atual:** para lançar um parcelado que já está andando, diga a parcela que o banco mostra ("3 de 10") e a fatura de agora. O app calcula quando a compra começou e quando acaba.
- **Dia da cobrança da assinatura:** anote o dia em que ela é cobrada (opcional). Aparece na lista de assinaturas e no detalhe, para conferir com o banco.
- **"Terceiros" e nomes parecidos:** ao escolher um nome que junta várias pessoas em "De quem é", o app sugere usar o nome de quem é, para o "Quem te deve" mostrar quanto cada uma deve. Em Pessoas, esses nomes sugerem renomear.

### Limites
- **Limite só deste mês à vista:** quando o mês tem limite próprio (ou renda e fatias próprias), o Mês avisa logo abaixo das caixinhas e oferece "Voltar ao padrão".
- **Ajustes › Caixinhas** explica que o limite padrão vale para todos os meses e mostra o caminho para mudar só um.
- **Trocar "Só este mês" e "Padrão"** na tela da renda dividida não apaga mais o que você digitou e ainda não salvou.
- **Fatia digitada errado** ("abc") agora avisa qual caixinha conferir e não salva; antes virava 0% sem aviso. Renda acima do limite do app tem aviso próprio.

### Celulares mais antigos
- Em Android com o navegador do sistema desatualizado, os cartões e botões ficavam sem fundo. Agora eles têm cor.

## 2.4.0 "Mais claro"

Cada aba ficou mais limpa: a tela mostra o que importa e o resto fica a um toque. Nenhuma função saiu do app e nenhuma conta mudou.

### Cartão
- **A fatura em primeiro lugar:** o total no topo e, logo abaixo, cada compra numa linha, com o valor e a parcela ("parcela 2/10").
- **Tocar numa compra abre o detalhe:** a parcela, a caixinha, o cartão e de quem é. Ali ficam Editar, Encerrar assinatura e Apagar compra, que antes apareciam soltos em cada linha.
- **Mais do cartão:** Parcelas, Assinaturas, Quem te deve, Próximas faturas, Pessoas e Meus cartões ficam recolhidos no fim da tela, cada um com um resumo de uma linha ("3 em andamento", "R$ 66,80 por mês"). Toque para abrir.
- **Escolher o cartão:** com mais de um cartão, os botões no alto mostram só a fatura de um deles; "Todos" volta à fatura somada.
- **"Arrumar"** virou uma linha curta, que abre quando você toca.

### Conferir a fatura com o banco
- **Novo:** em cada cartão, "Conferir com o banco" põe uma caixa de marcar ao lado de cada compra. Com o app do banco aberto ao lado, marque o que já aparece lá.
- **Quanto já bateu:** o resumo mostra "Conferido R$ X de R$ Y" e fica à vista enquanto você rola a lista.
- **Valor no banco hoje:** anote o que o banco mostra (dá para somar, como "10,64 + 490,32") e veja a diferença na hora. Se o banco mostra mais, tem algo lá que não está aqui.
- As marcas ficam guardadas para a próxima vez. Conferir não mexe em nenhuma conta.

### Mês
- **Três partes no alto: Resumo, Lançamentos e Gráficos.** O Resumo tem a sobra, as contas do mês e as caixinhas; Lançamentos tem a lista com a busca; os filtros (caixinha, forma de pagamento, todos os meses) ficam em "Filtros".
- **Os Gráficos moram no Mês**, sempre do mês que você está vendo. O link "Gráficos" do Início, a barra lateral do computador e o atalho 3 levam direto a eles. Tocar num dia do calendário abre os lançamentos daquele dia.
- Os avisos do Mês (backup, dados de exemplo) viraram uma linha com o botão ao lado.

### Metas e Início
- **Tocar numa meta abre o detalhe:** quanto falta, quanto rende, quando chega, e os botões Aportar, Retirar, Editar e Apagar.
- **Início:** o "Arrumar" virou uma linha curta, e o aviso de backup diz o risco numa frase ("Sem backup: se o aparelho se perder, os dados vão junto").

### Se você já usa o app
- **Nada some e nada muda nos seus dados:** é só o lugar onde cada coisa aparece. O "Como usar" mostra onde ficou cada coisa.
- Quem atualiza direto da 2.1 abre a 2.4 com tudo no lugar: lançamentos, cartões, parcelas, pessoas, metas, PIN e a data do último backup.
- Um backup feito nesta versão abre na 2.1 sem perder nada.

## 2.3.0 "Renda e fatias"

Um jeito opcional de montar o plano do mês: você diz quanto ganha, as contas fixas saem primeiro e o resto vira fatias, uma porcentagem para cada caixinha. Quem prefere os limites em reais não precisa mudar nada.

### Dividir a minha renda
- **Opcional:** em Mês › Ajustar limites, ligue "Dividir a minha renda" e informe a renda do mês. Desligado, tudo continua como antes.
- **Contas fixas primeiro:** os gastos fixos saem da renda pelo valor exato, e o que sobra é dividido em fatias. Exemplo: renda de R$ 3.000 e R$ 1.000 em contas fixas deixam R$ 2.000 para dividir; uma fatia de 25% para Lazer são R$ 500, mais as contas fixas que forem de Lazer.
- **O limite de cada caixinha** é a fatia dela mais as contas fixas dela. A fatura do cartão não sai da renda junto com os fixos: as parcelas já pesam nas caixinhas.
- **Sem caixinha:** o que as fatias não cobrem (até chegar a 100%, mais os centavos do arredondamento) aparece como dinheiro livre e conta como sobra do mês. A soma do plano nunca passa da renda.
- **Só este mês:** hora extra, 13º ou mês fraco? Mude a renda ou as fatias só no mês que você está vendo. "Padrão" vale do mês atual em diante.
- **Entrou mais que a renda:** se entrar dinheiro além da renda informada (o 13º, por exemplo), o Mês avisa ("Entrou R$ 500 a mais que a sua renda") e oferece "Dividir também", que usa o que entrou como a renda só daquele mês.
- **Apresentação inicial:** quem abre o app pela primeira vez pode informar a renda já na apresentação, ou pular.
- Valores com milhar e vírgula ("3.000,50") e fatias com vírgula ("33,33") são aceitos.

### Início mais simples
- **Início mais simples:** o saldo do mês em destaque, as caixinhas e as próximas contas; o resto foi para o Mês.
- **Onde ficou cada coisa:** as contas do mês, o "na conta" e a fita da renda estão no Mês; o ritmo do mês está nos Gráficos (link no Início); as metas ficam na aba Metas; os últimos lançamentos, na lista do Mês. Os atalhos viraram uma linha de links discreta.
- Nenhum dado e nenhuma conta mudaram: só o lugar onde cada coisa aparece.

### Se você já usa o app
- **Nada muda sozinho.** O app abre com os mesmos limites de antes, e o modo só liga quando você ligar.
- **Meses passados não mudam:** os limites que você digitou continuam valendo nos meses anteriores ao dia em que ligou o modo.
- **Desligar volta ao que era:** seus limites em reais ficam guardados e voltam quando você desliga a renda dividida.
- Backups antigos abrem normalmente.

## 2.2.0 "Contas do mês"

O cartão passou a pesar nas caixinhas, e o app ganhou um lugar para marcar o que já foi pago. Agora a sobra do Início é o que sobra de verdade do salário do mês, depois da fatura e das contas.

### O cartão dentro das caixinhas
- **A sua parte de cada parcela e de cada assinatura pesa na caixinha da compra, no mês em que a fatura vence.** Um presente em 10× de R$ 100 pesa R$ 100 em Lazer todo mês, até a última fatura. A parte de outras pessoas continua só em "Quem te deve".
- **Um lugar só para lançar no crédito:** ao escolher Crédito na folha de lançar (o botão +), você escolhe o cartão, a caixinha, as parcelas, se é assinatura e de quem é. O aviso "Cabe em Lazer de janeiro: sobram R$ 371" olha a fatura certa. O formulário "Nova compra" da aba Cartão saiu; editar uma compra abre a mesma folha.
- **Mês:** as parcelas do mês aparecem como linhas próprias (por exemplo "Presente · parcela 1/10 · Nubank"), entram na busca, nos filtros e na planilha, e contam nos Gráficos.
- **Tocar numa caixinha** (no Início ou no Mês) mostra o que pesou nela naquele mês, quanto já está comprometido no mês seguinte e deixa mudar o limite só daquele mês.

### Contas do mês
- **Contas do mês** no Início, no lugar de "A vencer" e de "Fatura que vence em": a fatura de cada cartão e os gastos fixos à vista, cada um com seu estado (a pagar, paga, considerada paga ou atrasada). Toque numa conta para marcar que pagou hoje; na fatura dá para informar o valor pago.
- **Considerada paga:** conta que venceu sem marca vale como paga, e o topo do cartão avisa ("3 contas venceram e foram consideradas pagas"), com "Conferir" e "Ok". Não há notificação nova.
- **Pagar não muda o plano:** o valor já pesava nas caixinhas. O pagamento só muda o "na conta".
- **Na conta:** uma linha nova no Início com o dinheiro que deve estar no banco e o que sobra depois das contas. O saldo passa sozinho de um mês para o outro: informe o saldo do banco uma vez e cada mês continua de onde o anterior parou. O "Conferir com o saldo real" usa a mesma conta.
- **Setas de mês no Início** (‹ ›), no mesmo mês do Mês e dos Gráficos.
- **Caixinha só de contas fixas** mostra "reservado para contas · 1 de 3 pagas" em vez de um "R$ 0,00" que parecia estouro. O ritmo do mês passou a contar só o dia a dia.

### Aba Cartão
- **Registrar pagamento** da fatura, com a data e o valor pago.
- **Parcelas** e **Assinaturas** em listas separadas, com "acaba em" e o total por mês. O topo diz quando acaba a última parcela sua.
- **Gasto fixo no crédito** agora orienta a lançar como assinatura do cartão.

### Backup
- No celular, "Exportar backup" e "Enviar backup" viraram um botão só, **Enviar backup**. No computador continua "Exportar backup".

### Se você já usa o app
- **Nada é apagado, trocado de lugar nem convertido sozinho.** Seus gastos, compras, fixos, limites, cartões, pessoas, recebidos e metas abrem como estavam.
- As parcelas só pesam nas caixinhas a partir da fatura do mês em que você abrir a 2.2. Os meses anteriores ficam como estavam.
- Compras do cartão sem caixinha não pesam em nenhuma até você escolher uma. Um cartão **Arrumar para a 2.2**, no Início e no Cartão, ajuda a escolher, a mover gastos lançados como Crédito para a fatura e a transformar fixos no crédito em assinaturas. Só muda alguma coisa quando você toca.
- Como as parcelas agora pesam, uma caixinha pode ficar curta no mês: confira os limites.
- Backups antigos abrem normalmente. Um backup feito na 2.2, aberto numa versão antiga, perde as marcas de contas pagas.

## 2.1.0
- **Pessoas e quem te deve:** seção nova no Cartão. Cadastre as pessoas uma vez, com nome e cor, e veja quanto cada uma te deve: a parte dela nas faturas até este mês que você ainda não marcou como recebidas, mais o que foi anotado fora do cartão. "Recebi tudo" marca de uma vez.
- **"De quem é" virou uma lista:** escolha Minha, uma pessoa, "Dividida" ou "+ Nova pessoa". Os nomes que você já usava viram pessoas sozinhos.
- **Compra dividida:** marque quem divide e o app reparte em partes iguais; dá para mudar o valor de cada parte. A fatura mostra só a sua parte como sua.
- **Editar compra:** toque em Editar numa compra para mudar qualquer coisa nela, inclusive de quem é.
- **Renomear junta:** trocar o nome de uma pessoa muda em todas as compras e dívidas; se o nome já existe, as duas viram uma só.
- **Dívidas fora do cartão:** anote Pix emprestado, dinheiro adiantado ou conta paga por alguém. É só anotação: não entra nas caixinhas nem nas entradas.
- Backups antigos abrem normalmente. Um backup feito nesta versão, aberto numa versão antiga, perde a divisão das compras e as dívidas fora do cartão.

## 2.0.5
- **Dias do mês sem tranco:** ao tocar num dia do calendário dos Gráficos, o Mês abre direto na lista daquele dia. Antes ele mostrava o topo por um instante, com os números contando, e depois pulava para a lista.

## 2.0.4
- **Salvar agora na pasta:** com a pasta do backup escolhida, um botão novo em Ajustes › Backup grava a cópia de hoje na pasta na hora, sem esperar o próximo lançamento.

## 2.0.3
- A fonte do texto (Figtree) também vem dentro do app: todo o app aparece igual em qualquer celular, mesmo sem internet.

## 2.0.2
- A fonte dos títulos (Cinzel) agora vem dentro do app: aparece igual em todo celular, mesmo sem internet. Antes, no Android, os títulos saíam numa fonte do próprio celular.

## 2.0.1

- **Android:** o app não tem mais a permissão de alarme exato. Ela vinha junto com a parte que mostra os lembretes, mas o app nunca precisou de hora exata. Os lembretes de contas a vencer continuam iguais; o Android pode entregá-los alguns minutos depois da hora marcada.
- A montagem do app passa a falhar se alguma permissão de alarme exato voltar, como já fazia com a de internet.
- **Android, faixas cinza:** em celulares com o navegador do sistema mais antigo, o espaço da barra de status e da barra de navegação ficava cinza. Agora ele fica na cor do fundo do tema, também ao trocar de tema e ao girar o celular. É o mesmo conserto do Orolon Player 1.26.7. Nesses celulares, o relógio, a bateria e os botões de navegação também passam a seguir o tema: escuros nos temas claros, claros nos escuros, mesmo com o celular em modo escuro.

## 2.0.0 "Noite Orologia"

A versão preparada para levar o Orolon Caixinhas à Google Play (ainda não publicada; primeiro vem um teste fechado). O app ficou com cara nova, ganhou uma tela de gráficos, um jeito de usar no computador de verdade e um widget no Android. Seus dados, o tema escolhido, o PIN e a pasta do backup continuam como estavam: nada muda no que fica guardado.

### Visual
- **Visual novo em todas as telas:** fundo com um brilho suave no alto, cartões translúcidos e cada caixinha tingida com a sua cor.
- **Início com arco:** o mostrador virou uma meia-lua em que cada pedaço é uma caixinha, na cor dela. Um marcador mostra em que ponto do mês você está. No centro ficam a sobra e quanto dá para gastar por dia.
- **Ritmo do mês:** uma etiqueta diz se você está acima ou abaixo do ritmo (o limite do mês dividido pelos dias), e um gráfico compara o que já foi gasto com o ritmo ideal.
- **Caixinhas em blocos** com um anel pequeno, o nome e quanto sobra. No Início também aparecem os **últimos gastos**.
- **Barra de baixo flutuante** com o botão **+** no meio para lançar um gasto. Os Ajustes ficam na engrenagem do topo.
- **Mês:** tocar num lançamento abre a edição, que agora tem o botão de apagar. A lista ficou mais limpa, sem os links "Editar" e "Apagar" em cada linha.
- A tela "Metas e investimentos" passou a se chamar **Metas**.

### No computador
- **Barra lateral** com todas as telas e o botão "+ Lançar".
- **Início em duas colunas**, com o arco, o ritmo e os últimos 6 meses de um lado e as caixinhas, as contas a vencer e os últimos gastos do outro.
- Mês, Cartão, Metas, Calculadoras e Ajustes aproveitam a largura da tela.
- **Atalhos de teclado:** **N** lança um gasto, **/** abre a busca do Mês, **Esc** volta um passo e **1** a **5** trocam entre Início, Mês, Gráficos, Cartão e Metas. Eles não disparam enquanto você digita.

### Gráficos
- **Tela própria de Gráficos**, sempre do mês escolhido:
  - **Ritmo do mês**, maior;
  - **Para onde foi:** uma rosca com a parte de cada caixinha;
  - **Últimos 6 meses:** o gasto de cada mês com a linha do limite; mês que passou do limite aparece em destaque;
  - **Dias do mês:** um calendário em que o dia fica mais forte quanto mais se gastou. Tocar num dia mostra a lista só daquele dia;
  - **Por forma de pagamento** e a comparação com o mês anterior, por caixinha.
- Tocar (ou passar o mouse) num ponto de qualquer gráfico mostra o valor. Dá para andar pelos pontos com o teclado, e o leitor de tela lê os valores.
- **Financiamento:** um gráfico novo mostra o saldo devedor ao longo do prazo, no SAC e no PRICE, e quanto a amortização extra encurta cada um.
- Os gráficos do Cartão e do simulador de juros seguem o mesmo desenho.

### Temas
- **Seis temas novos:** Ametista, Musgo e Grafite (escuros) e Areia, Névoa e Lírio (claros). São 14 ao todo, todos livres.
- A **galeria** mostra cada tema como uma miniatura do Início.
- Temas próprios podem ter a cor do **brilho do fundo**. Temas antigos e os do Orolon Player continuam valendo.
- **Visual leve:** uma chave em Ajustes › Aparência tira brilhos, degradês, sombras e desfoque. Ela liga sozinha se o aparelho mostrar que está lento ao abrir o app, avisa uma vez, e não liga de novo se você desligar.

### Movimento
- O arco e os anéis se enchem, os números contam até o valor, os gráficos se desenham ao aparecer, a troca de tela tem uma passagem curta e a folha de lançar entra com uma mola leve.
- Com "reduzir movimento" ligado no aparelho, nada se move: tudo aparece pronto.

### Backup
- **O backup automático cria a própria pasta:** ao escolher onde guardar (no celular ou no computador), o app cria ali dentro a pasta **"Orolon Caixinhas"** e grava nela. Se o lugar escolhido já se chama assim, ou já tem cópias do app, ele grava ali mesmo, como antes. Se já existe uma pasta "Orolon Caixinhas" (de outro celular, por exemplo), ele usa essa. Se a pasta for apagada, o app cria de novo na gravação seguinte. Quem já tinha escolhido a pasta continua gravando no mesmo lugar. Nenhuma permissão nova.

### Android
- **Widget "Lançar gasto"** para a tela inicial: um botão que abre o app direto na folha de lançar e, embaixo, a sobra do mês e quanto dá por dia. Com o PIN ligado, o widget não mostra valores, e o app pede o PIN antes de abrir a folha.
- **Ícone próprio na notificação** dos lembretes de contas a vencer.
- **Tela de ponta a ponta:** o app passa a desenhar até as bordas, atrás das barras do sistema, para não deixar uma faixa vazia em cima e embaixo em celulares com o navegador do sistema mais antigo. É o mesmo conserto do Orolon Player.
- O **APK de teste** agora se chama "Orolon Caixinhas (teste)" e, quando o app estiver na Google Play, fica instalado ao lado dele, cada um com os seus dados. Os dados de um APK de teste anterior à 2.0 não passam sozinhos para o novo: exporte um backup no antigo e importe no novo.
- O link de apoio pelo GitHub fica só no site.
- Continua sem a permissão de internet.

### Correções
- **Backup sem caixinhas:** importar um backup que não tinha nenhuma caixinha fazia o app parar de abrir. Agora ele abre com as caixinhas de fábrica.
- **Backup estragado ou adulterado:** importar um arquivo com campos fora do formato podia quebrar o app, que não abria mais. Agora o app confere cada campo ao ler (seus dados de verdade ficam exatamente como estão) e, se mesmo assim o backup não puder ser aberto, nada é trocado e o app avisa.
- **Gasto de uma caixinha apagada:** editar esse gasto podia passá-lo para outra caixinha sem você ver. Agora a folha mostra "Caixinha apagada" e o gasto só muda de caixinha se você escolher outra.
- **Forma de pagamento removida:** editar um gasto pago com uma forma que você já tinha tirado da lista podia trocar a forma sem avisar. Agora a forma do gasto continua a mesma até você mudar, e ela não aparece mais nos lançamentos novos.
- Um tema guardado com defeito no aparelho não impede mais o app de abrir.
- Na Aparência, a galeria tem duas colunas também em celular estreito.
- O nome do mês fica ao lado das setas em todos os temas, inclusive nos que usam a fonte do sistema.

## 1.9.0
- **Calculadoras** numa tela só: contas CLT, **financiamento de imóvel** (SAC e PRICE lado a lado, com correção, amortização extra e aviso quando a parcela passa de 30% da renda), juros compostos e "quanto guardar por mês".
- **A vencer:** o Início avisa das faturas e dos gastos fixos que vencem nos próximos 7 dias.
- **Ajustes em partes:** Caixinhas, Pagamento e rendimento, Aparência, Bloqueio por PIN, Backup e dados, Lembretes e Sobre.
- A lista do Mês mostra os 8 lançamentos mais recentes e o resto a pedido.
- **App Android (em teste):** voltar fecha uma coisa por vez, backup e planilha saem pelo compartilhamento, backup automático numa pasta escolhida e lembrete de contas a vencer por notificação. Sem permissão de internet.

## 1.8
- **Movimento:** ao abrir o app o mostrador gira e se desenha, e a sobra conta até o valor. Ao lançar, o pedaço da caixinha cresce; se ela estoura, treme e mostra "passou R$ X". Meta batida ganha brilho, e os gráficos se desenham ao aparecer. Com "reduzir movimento", tudo parado.
- 1.8.1 a 1.8.4: acertos do movimento, caixas de marcar com o texto em linha, ícone novo também na aba do navegador e o aviso "passou" sem cortes em nomes compridos.

## 1.7.0
- **Backup automático:** uma cópia por dia neste aparelho (7 dias) e mais uma antes de importar ou apagar tudo. No Chrome e no Edge do computador, dá para escolher uma pasta e o app grava ali um arquivo por dia.
- O app passou a se chamar **Orolon Caixinhas**.

## 1.6.0
- **Visual novo:** um mostrador grande em que cada pedaço do anel é uma caixinha, telas mais limpas e ícone novo, irmão do ícone do Orolon Player.

## 1.5
- **Lançar de qualquer tela:** um botão sempre à mão abre a folha com valor, caixinha e o aviso de "cabe / não cabe". Editar um gasto usa a mesma folha.
- **Início mais direto:** a sobra do mês, as caixinhas, a fatura, as metas e atalhos.
- **Caixinhas com ícone:** 27 desenhos, na cor de cada caixinha.
- 1.5.1: barra com 5 abas, Calculadoras no Início e textos revisados.

## Antes da 1.5
- 1.4: busca e filtros nos lançamentos, gráficos, planilha CSV e bloqueio por PIN.
- 1.3: Início, entradas de dinheiro, gastos fixos, edição de gastos, galeria de temas, guia "Como usar", botões "?" de ajuda e caixinhas à sua maneira.
- Primeiras versões: caixinhas com limite, cartão e parcelas, metas, calculadoras CLT e os temas Orologia Noite e Dia.
