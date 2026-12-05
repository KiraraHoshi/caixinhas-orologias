// Gera as imagens do Orolon Caixinhas a partir do app de verdade, num Chrome sem janela (nada é instalado, sem bibliotecas).
// Uso: node scripts/prints-loja.mjs [loja|readme] [número ...]
//   loja   -> loja/pt: 8 capturas 1080×1920 com legenda, numa moldura de celular, e a imagem de destaque 1024×500
//   readme -> docs/: as imagens do README (seis de celular e duas de PC, 1280×800)
//   sem nada, gera os dois conjuntos; os números escolhem só algumas imagens do conjunto (ex.: loja 3 5).
//   medir <cena> <largura> <alturas> -> diz, para cada altura (ex.: 800,840), em que rolagens a cena tem corte limpo.
// O celular é 360×800. Cada foto rola até a barra flutuante cair entre dois cartões, sem texto meio escondido (enquadrar);
// se não houver um jeito, o script para com erro e diz o que ficou cortado.
// Os dados são inventados aqui (uma casa com contas comuns; nenhum nome de pessoa nem de banco de verdade) e o "hoje"
// fica preso em 19/11/2026 às 10h30, para o script dar sempre as mesmas imagens. Com "reduzir movimento", nada está no meio
// de uma animação na hora da foto.
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { abrirChrome } from "../testes/chrome.mjs";

const RAIZ = fileURLToPath(new URL("../", import.meta.url));
const TIPOS = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const HOJE = [2026, 10, 19, 10, 30]; // 19/11/2026, 10h30 (mês começa em 0)

/* ---- textos das imagens da loja (ordem = ordem na Play) ---- */
const LOJA = {
  destaque: ["Orolon Caixinhas", "O dinheiro do mês dividido em caixinhas, com limite e sem susto", "Sem anúncios · Sem conta · Sem internet"],
  prints: [
    ["inicio", "Quanto sobra no mês", "O saldo, quanto dá por dia e as próximas contas"],
    ["lancar", "Cabe ou não cabe?", "No crédito, veja se a parcela cabe na caixinha do mês da fatura"],
    ["graficos", "Para onde foi o dinheiro", "Ritmo do mês e para onde foi cada real"],
    ["mes", "Cada gasto na sua caixinha", "Limite, o que já pesou e quanto sobra por dia, caixinha a caixinha"],
    ["cartao", "Cartão sem susto", "Confira a fatura com o app do banco, compra por compra"],
    ["metas", "Metas que andam", "Quanto falta e em quanto tempo você chega lá"],
    ["calc", "Financiamento sem mistério", "SAC ou PRICE, e o que a amortização extra economiza"],
    ["temas", "Do seu jeito", "14 temas claros e escuros, ou crie o seu"],
  ],
};
/* ---- imagens do README: [arquivo, cena, tema, largura, altura, escala] ---- */
const README = [
  ["1-inicio.png", "inicio", "noite", 360, 800, 1.5],
  ["2-mes.png", "mes", "noite", 360, 800, 1.5],
  ["3-graficos.png", "graficos", "noite", 360, 800, 1.5],
  ["4-cartao.png", "cartao", "dia", 360, 800, 1.5],
  ["5-temas.png", "temas", "g-lirio", 360, 800, 1.5],
  ["6-calculadoras.png", "calc", "g-ametista", 360, 800, 1.5],
  ["7-pc-inicio.png", "inicio", "noite", 1280, 800, 1],
  ["8-pc-graficos.png", "graficos", "noite", 1280, 800, 1],
];
const TEMA_LOJA = { temas: "g-areia" }; // na loja, as outras cenas ficam no tema padrão (noite)

/* ---- dados inventados ----
   Montados aqui no formato que o app guarda (chave caixinhas-orologia-v1), e não a partir do carregarExemplo: as funções do
   app ficam num bloco fechado, sem acesso de fora. Para o script avisar se um dia o app deixar de entender estes dados, cada
   cena confere antes da foto que não há NaN/Infinity/undefined na tela e que a sobra do Início é a esperada (SOBRA). */
const SOBRA = "R$ 2.059,00";
function dados() {
  const pad = (n) => String(n).padStart(2, "0");
  const [ano, mes0, dia] = HOJE, chave = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1);
  const mesK = (n) => chave(new Date(ano, mes0 - n, 1)); // n meses antes do atual
  const caixinhas = [
    { id: "moradia", nome: "Moradia", cor: "#8FB8F5", icone: "casa" },
    { id: "mercado", nome: "Mercado", cor: "#8FD3B4", icone: "mercado" },
    { id: "transporte", nome: "Transporte", cor: "#F2A48A", icone: "carro" },
    { id: "saude", nome: "Saúde", cor: "#F28FB8", icone: "saude" },
    { id: "lazer", nome: "Lazer", cor: "#E3C98A", icone: "lazer" },
    { id: "objetivos", nome: "Objetivos", cor: "#C9A6F5", icone: "alvo" },
  ];
  const limitesPadrao = { moradia: 2400, mercado: 1300, transporte: 500, saude: 350, lazer: 700, objetivos: 700 };
  let n = 0;
  const g = (k, d, valor, descricao, caixinha, forma) => ({ id: "g" + (++n), valor, descricao, caixinha, forma, data: k + "-" + pad(d), criado: 1790000000000 + n * 60000 });
  // um mês comum; `v` varia um pouco os valores de um mês para o outro, `extra` acrescenta o que foi daquele mês
  const comum = (k, v, extra = []) => [
    g(k, 6, 498.6 * v, "Mercado do mês", "mercado", "Débito"), g(k, 9, 84 * v, "Feira", "mercado", "Pix"), g(k, 14, 31.5, "Padaria", "mercado", "Pix"),
    g(k, 21, 112.4 * v, "Açougue", "mercado", "Débito"), g(k, 26, 146.3 * v, "Mercado da semana", "mercado", "Débito"),
    g(k, 12, 171.4 * v, "Conta de luz", "moradia", "Pix"), g(k, 18, 76.9, "Água", "moradia", "Pix"), g(k, 23, 118, "Gás", "moradia", "Dinheiro"),
    g(k, 7, 225 * v, "Combustível", "transporte", "Crédito"), g(k, 13, 27.9, "Corrida de aplicativo", "transporte", "Pix"), g(k, 24, 19.5, "Estacionamento", "transporte", "Pix"),
    g(k, 11, 58.7 * v, "Farmácia", "saude", "Débito"),
    g(k, 8, 94 * v, "Pizza com amigos", "lazer", "Pix"), g(k, 20, 62, "Cinema", "lazer", "Crédito"), g(k, 27, 138.5 * v, "Restaurante", "lazer", "Crédito"),
    g(k, 3, 150, "Guardado para a viagem", "objetivos", "Pix"),
    ...extra,
  ].map((x) => Object.assign(x, { valor: Math.round(x.valor * 100) / 100 }));
  const meses = {};
  const salario = (k) => [{ id: "e" + k, valor: 5400, descricao: "Salário", data: k + "-05", criado: 1790000000000 }];
  meses[mesK(5)] = { gastos: comum(mesK(5), 0.96, [g(mesK(5), 16, 180, "Consulta", "saude", "Pix")]), entradas: salario(mesK(5)) };
  meses[mesK(4)] = { gastos: comum(mesK(4), 1.02, [g(mesK(4), 22, 89.9, "Livro", "lazer", "Pix")]), entradas: salario(mesK(4)) };
  meses[mesK(3)] = { gastos: comum(mesK(3), 1.08, [g(mesK(3), 15, 1480, "Conserto do carro", "transporte", "Crédito"), g(mesK(3), 19, 240, "Show", "lazer", "Crédito")]), entradas: salario(mesK(3)) };
  meses[mesK(2)] = { gastos: comum(mesK(2), 0.98, [g(mesK(2), 10, 197, "Curso online", "objetivos", "Pix")]), entradas: salario(mesK(2)) };
  meses[mesK(1)] = { gastos: comum(mesK(1), 1.0, [g(mesK(1), 17, 129.9, "Presente de aniversário", "lazer", "Pix")]), entradas: salario(mesK(1)) };
  // o mês atual, até o dia 19
  const k = mesK(0);
  meses[k] = {
    gastos: [
      g(k, 3, 150, "Guardado para a viagem", "objetivos", "Pix"), g(k, 6, 512.8, "Mercado do mês", "mercado", "Débito"), g(k, 7, 230, "Combustível", "transporte", "Crédito"),
      g(k, 8, 96, "Pizza com amigos", "lazer", "Pix"), g(k, 9, 86, "Feira", "mercado", "Pix"), g(k, 11, 54.7, "Farmácia", "saude", "Débito"),
      g(k, 12, 176.4, "Conta de luz", "moradia", "Pix"), g(k, 13, 28.9, "Corrida de aplicativo", "transporte", "Pix"), g(k, 14, 31.5, "Padaria", "mercado", "Pix"),
      g(k, 15, 62, "Cinema", "lazer", "Crédito"), g(k, 16, 104.9, "Açougue", "mercado", "Débito"), g(k, 18, 78.3, "Água", "moradia", "Pix"),
      g(k, 19, 23.9, "Café com a equipe", "lazer", "Pix"),
    ],
    entradas: salario(k).concat([{ id: "efreela", valor: 800, descricao: "Freela de design", data: k + "-15", criado: 1790000000001 }]),
  };
  // gastos fixos: o app lança sozinho, uma vez por mês, desde o mês de criação
  const fixos = [
    { id: "f1", desc: "Aluguel", valor: 1450, caixinha: "moradia", forma: "Pix", dia: 5, desde: mesK(5), pulados: [] },
    { id: "f2", desc: "Internet", valor: 99.9, caixinha: "moradia", forma: "Débito", dia: 10, desde: mesK(5), pulados: [] },
  ];
  const cartoes = [{ id: "k1", nome: "Cartão principal", fecha: 28, vence: 5 }, { id: "k2", nome: "Cartão da casa", fecha: 15, vence: 22 }];
  const compras = [
    { id: "c1", cartao: "k1", desc: "Geladeira", valorParcela: 289.9, parcelas: 12, inicio: mesK(3), dono: "", caixinha: "moradia" },
    { id: "c2", cartao: "k1", desc: "Notebook", valorParcela: 349, parcelas: 10, inicio: mesK(1), dono: "", caixinha: "objetivos" },
    { id: "c3", cartao: "k2", desc: "Streaming de música", valorParcela: 21.9, parcelas: 0, inicio: mesK(5), dono: "", caixinha: "lazer" },
    { id: "c4", cartao: "k2", desc: "Streaming de filmes", valorParcela: 44.9, parcelas: 0, inicio: mesK(5), dono: "", caixinha: "lazer" },
    { id: "c5", cartao: "k2", desc: "Fone de ouvido", valorParcela: 79.9, parcelas: 3, inicio: mesK(0), dono: "Irmã", caixinha: "lazer" },
  ];
  const metas = [
    { id: "m1", nome: "Reserva de emergência", onde: "Conta com rendimento diário", alvo: 15000, atual: 6200, aporte: 500, taxa: 13.75 },
    { id: "m2", nome: "Viagem de férias", onde: "Caixinha do banco", alvo: 6000, atual: 2350, aporte: 300, taxa: 13.75 },
  ];
  // 2.2: no mês atual e no anterior, o crédito já está na fatura (as compras abaixo): gasto de Crédito solto faria o app oferecer "Arrumar para a 2.2"
  for (const m of [meses[mesK(1)], meses[k]]) for (const x of m.gastos) if (x.forma === "Crédito") x.forma = "Débito";
  // 2.2: a fatura do cartão principal e o aluguel já pagos neste mês (a academia e a internet ficam como "consideradas pagas")
  meses[k].contas = { "c:k1": { pago: k + "-05", valor: 638.9 }, "f:f1": { pago: k + "-05" } };
  const dd = k + "-" + pad(dia);
  return { v: 1, cartaoNoPlanoDesde: k, avisoContas: dd, caixinhas, limitesPadrao, formas: ["Pix", "Débito", "Crédito", "Dinheiro"], cartoes, compras, recebidos: {}, fixos, metas, taxaRef: 13.75, meses, onboarded: true, guiaVisto: true };
}

/* ---- o que roda na página antes do app: "hoje" preso, dados e tema ---- */
function antesDoApp(hoje, estado, tema) {
  const R = Date, base = new R(hoje[0], hoje[1], hoje[2], hoje[3], hoje[4]).getTime(), t0 = R.now();
  class D extends R { constructor(...a) { if (a.length) super(...a); else super(base + (R.now() - t0)); } static now() { return base + (R.now() - t0); } }
  window.Date = D;
  localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(estado));
  localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] }));
  localStorage.setItem("caixinhas-orologia-backup", JSON.stringify(base)); // backup feito hoje: sem o aviso de backup
}

/* ---- corte limpo: roda na página e diz o que a barra flutuante de baixo (ou a borda de cima) corta ----
   Sujo é: a borda de cima da barra atravessar um cartão ou uma linha de texto, algum texto aparecer entre a barra e o
   pé da tela (meio escondido), ou, com a tela rolada, a borda de cima da tela atravessar um cartão ou um texto. */
function corteSujo() {
  const bar = document.querySelector(".tabs"), H = innerHeight, sujos = [];
  const rb = bar && getComputedStyle(bar).display !== "none" && !document.querySelector(".folha:not([hidden])") ? bar.getBoundingClientRect() : null;
  const raiz = document.querySelector(".folha:not([hidden])") || [...document.querySelectorAll(".view")].find((v) => !v.hidden) || document.body;
  const nome = (e) => e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.classList.length ? "." + [...e.classList].join(".") : "");
  const util = (rb ? rb.top : H) - 20;
  const CART = ".n-vidro,.panel,details,.n-resumo,.box,.n-fatura,.meta-card,.n-bloco,.tema-card,.guia-card,.n-lanc,.fin-lado .r,.fin-lado h4,#c-fin .row,#c-fin>.flat>*";
  // uma linha corta o cartão quando o que ele mostra fica dos dois lados dela; passar só pela margem de dentro é limpo
  const corta = (c, y) => { let a = Infinity, b = -Infinity; for (const e of c.querySelectorAll("*")) { const q = e.getBoundingClientRect(); if (q.width > 0 && q.height > 0) { a = Math.min(a, q.top); b = Math.max(b, q.bottom); } } return a < y - 1 && b > y + 1; };
  // o + sai um pouco acima da barra: texto inteiro atrás dele some, mas texto meio coberto por ele fica feio
  const fab = document.querySelector("#fab"), rf = rb && fab ? fab.getBoundingClientRect() : null;
  for (const c of raiz.querySelectorAll(CART)) {
    const r = c.getBoundingClientRect();
    if (!r.height || r.height > util * 0.9) continue; // contêiner maior que a tela: valem as peças de dentro
    if (rb && r.top < rb.top - 2 && r.bottom > rb.top + 2 && corta(c, rb.top)) sujos.push("a barra corta " + nome(c));
    if (scrollY > 0 && r.top < -1 && r.bottom > 0.5 && (corta(c, 0) || r.bottom < 40)) sujos.push("o topo corta " + nome(c));
    if (scrollY > 0 && r.top >= -1 && r.top < 6) sujos.push("cartão colado no topo: " + nome(c)); // a moldura arredondada o cortaria
  }
  // desenhos soltos (barras de progresso, pontos, ícones) aparecendo entre a barra e o pé da tela também sujam
  if (rb) for (const e of raiz.querySelectorAll("*")) {
    if (e.children.length) continue;
    const r = e.getBoundingClientRect();
    // (traços finos, como a barra de progresso de 8 px, não contam: lá embaixo eles leem como a borda do cartão seguinte)
    if (r.width > 0 && r.height >= 12 && r.bottom > rb.bottom + 1 && r.top < H) { sujos.push("desenho embaixo da barra: " + nome(e)); break; }
  }
  // campos e botões contam como texto (o que está escrito neles não é um nó de texto da página)
  for (const e of raiz.querySelectorAll("input, select, textarea, button")) {
    const r = e.getBoundingClientRect(); if (!r.width || !r.height || e.closest(".tabs")) continue;
    if (rb && r.top < rb.top - 1 && r.bottom > rb.top + 1) sujos.push("a barra corta o campo " + nome(e));
    if (rb && r.bottom > rb.bottom + 1 && r.top < H) sujos.push("campo embaixo da barra: " + nome(e));
    if (scrollY > 0 && r.top < -1 && r.bottom > 1) sujos.push("o topo corta o campo " + nome(e));
  }
  // o cabeçalho do app (símbolo, engrenagem) não pode ficar pela metade no topo
  if (scrollY > 0) for (const e of document.querySelectorAll("header.top svg, header.top img, header.top a, header.top button")) {
    const r = e.getBoundingClientRect();
    if (r.height && r.top < -1 && r.bottom > 1) sujos.push("o topo corta " + nome(e));
  }
  // textos da tela toda (inclusive o cabeçalho do app, fora da aba), menos os da própria barra e do aviso
  const w = document.createTreeWalker(document.querySelector(".folha:not([hidden])") || document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) {
    if (!n.textContent.trim() || n.parentElement.closest(".tabs, #toast, .n-lado, script, style")) continue;
    const g = document.createRange(); g.selectNodeContents(n);
    for (const r of g.getClientRects()) {
      if (!r.width || !r.height) continue;
      const t = '"' + n.textContent.trim().slice(0, 24) + '"';
      if (rb && r.top < rb.top - 1 && r.bottom > rb.top + 1) sujos.push("a barra corta o texto " + t);
      if (rf && r.top < rf.top - 1 && r.bottom > rf.top + 1 && r.right > rf.left && r.left < rf.right) sujos.push("o + corta o texto " + t);
      if (rb && r.bottom > rb.bottom + 1 && r.top < H) sujos.push("texto embaixo da barra: " + t);
      if (scrollY > 0 && r.top < 0 && r.bottom > 0) sujos.push("texto cortado no topo: " + t);
    }
  }
  return sujos;
}
// rola a partir de y0 até achar um corte limpo (no máximo `ate` px); sem achar, para com erro
async function enquadrar(p, y0 = 0, ate = 500) {
  const r = await p.avaliar((y0, ate, f) => {
    const sujo = new Function("return (" + f + ")()");
    const max = document.documentElement.scrollHeight - innerHeight;
    for (let y = y0; y <= Math.min(max, y0 + ate); y++) { scrollTo(0, y); if (!sujo().length) return { ok: true, y }; }
    // no fim da página não há para onde descer: procura subindo
    for (let y = Math.min(y0, max) - 1; y >= Math.max(0, y0 - ate); y--) { scrollTo(0, y); if (!sujo().length) return { ok: true, y }; }
    scrollTo(0, y0); return { ok: false, sujos: sujo() };
  }, y0, ate, corteSujo.toString());
  if (!r.ok) throw new Error("sem corte limpo a partir de " + y0 + " px: " + r.sujos.slice(0, 6).join("; "));
  return r.y;
}

/* ---- as cenas: cada uma deixa o app na tela que será fotografada ---- */
const CENAS = {
  inicio: async (p) => {
    await p.aba("inicio"); // desde a 2.3 o Início é só o saldo, as caixinhas e as próximas contas: a foto começa no topo
  },
  lancar: async (p) => {
    await p.aba("inicio");
    await p.avaliar(() => document.querySelector("#fab").click()); await espera(300);
    await p.avaliar(() => {
      const v = document.querySelector("#gValor"); v.value = "45,90"; v.dispatchEvent(new Event("input", { bubbles: true }));
      const f = document.querySelector("#gForma"); f.value = "Crédito"; f.dispatchEvent(new Event("change", { bubbles: true }));
      document.querySelector('#gCats input[value="lazer"]').click();
      const d = document.querySelector("#gDesc"); d.value = "Fone de ouvido"; d.dispatchEvent(new Event("input", { bubbles: true }));
      const q = document.querySelector("#gParc"); q.value = "3"; q.dispatchEvent(new Event("input", { bubbles: true }));
      document.activeElement && document.activeElement.blur();
    });
  },
  graficos: async (p) => { await p.aba("graficos"); },
  mes: async (p) => { await p.aba("mes"); },
  // (o enquadrar procura, a partir do topo, a primeira rolagem em que a barra cai entre dois cartões)
  cartao: async (p) => {
    await p.aba("cartao"); // 2.4: a fatura no topo, em linhas; parcelas, assinaturas e o resto ficam em "Mais do cartão"
    // 2.4: o cartão principal em conferência com o banco: a geladeira já marcada e o valor do app do banco anotado
    await p.avaliar(() => document.querySelector('#cartEsc [data-act="cart-sel"][data-id="k1"]').click()); await espera(150);
    await p.avaliar(() => document.querySelector('#cartFaturas [data-act="conferir"][data-id="k1"]').click()); await espera(150);
    await p.avaliar(() => {
      document.querySelector('#cartFaturas input[data-conf="c1"]').click();
      const b = document.querySelector("#confBanco"); b.value = "667,80"; b.dispatchEvent(new Event("input", { bubbles: true }));
      document.activeElement && document.activeElement.blur();
    });
    await espera(200);
    // no celular, começa no bloco do cartão (o enquadrar segue dali até um corte limpo)
    await p.avaliar(() => { if (innerWidth < 900) scrollTo(0, Math.max(0, document.querySelector('#cartFaturas .n-fatura[data-cartao="k1"]').getBoundingClientRect().top + scrollY - 12)); });
  },
  // 2.4: a lista das metas ficou curta (a barra de baixo sempre cortaria algo): a foto é a folha da reserva, aberta por cima da lista
  metas: async (p) => {
    await p.aba("metas");
    await p.avaliar(() => { if (innerWidth < 900) document.querySelector('#metasLista [data-act="ver-meta"][data-id="m1"]').click(); }); await espera(300);
    await p.avaliar(() => document.activeElement && document.activeElement.blur()); // sem o anel de foco no × da folha
  },
  calc: async (p) => {
    await p.aba("calc");
    await p.avaliar(() => {
      document.querySelector('[data-calc="fin"]').click();
      for (const [id, v] of [["iRenda", "9000"], ["iExtra", "500"]]) { const e = document.querySelector("#" + id); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); }
      document.activeElement && document.activeElement.blur();
    });
    await espera(200);
    // começa no título do cartão "Financiamento de imóvel" (o enquadrar segue dali até um corte limpo)
    await p.avaliar(() => { if (innerWidth < 900) scrollTo(0, Math.max(0, document.querySelector("#c-fin").getBoundingClientRect().top + scrollY - 12)); });
  },
  // a galeria a partir dos temas novos da 2.0 (Ametista, Musgo, Grafite, Areia, Névoa, Lírio), com o nome de cada um
  temas: async (p) => {
    await p.aba("ajustes/aparencia");
    await p.avaliar(() => { const b = document.querySelector('#temaBox [data-tm="usar"][data-id="g-ametista"]'); if (b) scrollTo(0, Math.max(0, b.closest(".tema-card").getBoundingClientRect().top + scrollY - 6)); }); // as fileiras ficam a 10 px
  },
};

/* ---- moldura das imagens da loja ---- */
const CSS_BASE = `*{margin:0;box-sizing:border-box}body{font-family:"Segoe UI",system-ui,sans-serif;color:#F2EEF9;overflow:hidden;background:radial-gradient(120% 60% at 50% 0%,#3a3068 0%,#1a1530 46%,#0c0a14 100%)}
.cel{background:#07060d;border:2px solid #2b2540;box-shadow:0 30px 80px #0009,inset 0 0 0 2px #15121f}.cel img{display:block}`;
const htmlPrint = (img, titulo, sub) => `<!doctype html><meta charset="utf-8"><style>${CSS_BASE}
body{width:1080px;height:1920px;text-align:center}
.topo{height:410px;display:flex;flex-direction:column;justify-content:center;align-items:center;gap:30px;padding:30px 70px 10px}
h1{font-family:Constantia,Georgia,serif;font-size:84px;line-height:1.08;letter-spacing:-.01em;font-weight:700;text-wrap:balance;color:#F5EBD2}
p{font-size:42px;line-height:1.25;color:#CFC6EE;text-wrap:balance}
.cel{width:680px;height:1462px;border-radius:84px;margin:0 auto;padding:18px}.cel img{width:640px;height:1422px;border-radius:66px}</style>
<div class="topo"><h1>${titulo}</h1><p>${sub}</p></div><div class="cel"><img src="${img}"></div>`;
const htmlDestaque = (icone, a, b, [nome, frase, selos]) => `<!doctype html><meta charset="utf-8"><style>${CSS_BASE}
body{width:1024px;height:500px;background:radial-gradient(90% 120% at 22% 18%,#3d3270 0%,#1a1530 52%,#0c0a14 100%);position:relative}
.ic{position:absolute;left:64px;top:70px;width:112px;height:112px;border-radius:26px;box-shadow:0 12px 30px #0007}
h1{position:absolute;left:64px;top:200px;font-family:Constantia,Georgia,serif;font-size:56px;letter-spacing:-.01em;font-weight:700;white-space:nowrap;color:#F5EBD2}
.f{position:absolute;left:64px;top:282px;width:440px;font-size:25px;line-height:1.3;color:#E4DCF6}.s{position:absolute;left:64px;top:404px;font-size:17px;font-weight:600;color:#B9B3F2;white-space:nowrap}
.cel{position:absolute;width:236px;height:412px;border-radius:30px;padding:6px}.cel img{width:220px;height:396px;border-radius:24px;object-fit:cover;object-position:top}
.c1{left:570px;top:70px;transform:rotate(-5deg)}.c2{left:782px;top:36px;transform:rotate(4deg)}</style>
<img class="ic" src="${icone}"><h1>${nome}</h1><div class="f">${frase}</div><div class="s">${selos}</div>
<div class="cel c1"><img src="${a}"></div><div class="cel c2"><img src="${b}"></div>`;

/* ---- servidor e páginas ---- */
function servir() {
  const srv = createServer(async (req, res) => {
    let c = decodeURIComponent(new URL(req.url, "http://x").pathname); if (c.endsWith("/")) c += "index.html";
    const f = resolve(RAIZ, "." + c);
    if (!f.startsWith(resolve(RAIZ))) { res.writeHead(403); return res.end(); }
    try { const d = await readFile(f); res.writeHead(200, { "content-type": TIPOS[extname(f)] || "application/octet-stream", "cache-control": "no-store" }); res.end(d); } catch { res.writeHead(404); res.end(); }
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}
async function pagina(cr, w, h, escala) {
  const { browserContextId } = await cr.enviar("Target.createBrowserContext");
  const { targetId } = await cr.enviar("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await cr.enviar("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, q) => cr.enviar(m, q, sessionId);
  await s("Runtime.enable"); await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: escala, mobile: w < 900 });
  await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const avaliar = async (fn, ...args) => {
    const r = await s("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("na página: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  return {
    s, avaliar,
    abrirApp: async (url, estado, tema) => {
      await s("Page.addScriptToEvaluateOnNewDocument", { source: `(${antesDoApp})(${JSON.stringify(HOJE)}, ${JSON.stringify(estado)}, ${JSON.stringify(tema)})` });
      await s("Page.navigate", { url });
      for (let i = 0; i < 200; i++) { try { if (await avaliar(() => document.readyState === "complete" && !!window.TemaCx)) break; } catch {} await espera(50); }
      await espera(400);
    },
    aba: async (t) => { await avaliar((x) => { location.hash = "#" + x; }, t); await espera(350); },
    conteudo: async (html) => { const { frameTree } = await s("Page.getFrameTree"); await s("Page.setDocumentContent", { frameId: frameTree.frame.id, html }); await avaliar(() => Promise.all([...document.images].map((i) => i.decode()))); await espera(150); },
    foto: async (formato) => (await s("Page.captureScreenshot", formato === "jpeg" ? { format: "jpeg", quality: 92 } : { format: "png" })).data,
    fechar: () => cr.enviar("Target.disposeBrowserContext", { browserContextId }).catch(() => {}),
  };
}
// abre o app com os dados, monta a cena e fotografa a tela (PNG em base64)
async function fotografar(cr, base, cena, tema, w, h, escala) {
  const p = await pagina(cr, w, h, escala);
  try {
    await p.abrirApp(`${base}/index.html`, dados(), tema);
    await CENAS[cena](p);
    await espera(500);
    await p.avaliar(() => { const t = document.querySelector("#toast"); if (t) t.hidden = true; });
    // o app entendeu os dados? (sem NaN/Infinity/undefined e com a sobra esperada no Início)
    const conf = await p.avaliar(() => ({ ruim: (document.body.innerText.match(/NaN|Infinity|undefined/) || [])[0] || "", sobra: (document.querySelector("#inSobra") || {}).textContent || "" }));
    if (conf.ruim) throw new Error(`${cena}: a tela mostra "${conf.ruim}": o app não entendeu os dados inventados`);
    if (conf.sobra.replace(/\s+/g, " ").trim() !== SOBRA) throw new Error(`${cena}: a sobra do Início devia ser ${SOBRA}, veio "${conf.sobra.trim()}"`);
    // a barra flutuante cai entre dois cartões, sem texto meio escondido (procura a partir de onde a cena deixou)
    await enquadrar(p, await p.avaliar(() => scrollY), 900);
    return await p.foto("png");
  } finally { await p.fechar(); }
}

/* ---- execução ---- */
if (process.argv[2] === "medir") { // node scripts/prints-loja.mjs medir cena largura altura: o que a barra de baixo corta
  const [, , , cena, w, h] = process.argv, srv = await servir(), cr = await abrirChrome({ prefixo: "caixinhas-prints-" });
  for (const hh of h.split(",").map(Number)) {
    const p = await pagina(cr, Number(w), hh, 1);
    await p.abrirApp(`http://127.0.0.1:${srv.address().port}/index.html`, dados(), "noite"); await CENAS[cena](p); await espera(400);
    const y = await p.avaliar(() => scrollY), s = await p.avaliar(corteSujo);
    const limpo = await p.avaliar((f) => { // todas as rolagens com corte limpo, em faixas
      const sujo = new Function("return (" + f + ")()"), max = document.documentElement.scrollHeight - innerHeight, faixas = [];
      for (let y = 0; y <= max; y++) { scrollTo(0, y); if (!sujo().length) { const u = faixas[faixas.length - 1]; if (u && u[1] === y - 1) u[1] = y; else faixas.push([y, y]); } }
      return faixas.map((f) => f[0] + "-" + f[1]).join(" ");
    }, corteSujo.toString());
    console.log(`${cena} ${w}x${hh} y=${y}: ${s.length ? s.slice(0, 3).join("; ") : "limpo"} | primeiro limpo: ${limpo}`);
    await p.fechar();
  }
  await cr.fechar(); srv.close(); process.exit(0);
}
const args = process.argv.slice(2), conjuntos = args.filter((a) => a === "loja" || a === "readme"), quais = args.filter((a) => /^\d+$/.test(a)).map(Number);
const srv = await servir(), base = `http://127.0.0.1:${srv.address().port}`;
const cr = await abrirChrome({ prefixo: "caixinhas-prints-", extra: ["--lang=pt-BR", "--accept-lang=pt-BR", "--hide-scrollbars"] });
try {
  if (!conjuntos.length || conjuntos.includes("loja")) {
    const pasta = join(RAIZ, "loja", "pt"), telas = {};
    await mkdir(pasta, { recursive: true });
    for (const [i, [cena, titulo, sub]] of LOJA.prints.entries()) {
      if (quais.length && !quais.includes(i + 1)) continue;
      // tela do celular em 360×800 (o tamanho mais comum de Android), fotografada a 640×1422 para caber na moldura
      telas[cena] = "data:image/png;base64," + await fotografar(cr, base, cena, TEMA_LOJA[cena] || "noite", 360, 800, 640 / 360);
      const m = await pagina(cr, 1080, 1920, 1);
      await m.conteudo(htmlPrint(telas[cena], titulo, sub));
      await writeFile(join(pasta, `print-${i + 1}-${cena}.jpg`), Buffer.from(await m.foto("jpeg"), "base64"));
      await m.fechar();
      console.log(`loja/pt/print-${i + 1}-${cena}.jpg`);
    }
    if (telas.inicio && telas.graficos) {
      const icone = "data:image/png;base64," + (await readFile(join(RAIZ, "icon-512.png"))).toString("base64");
      const m = await pagina(cr, 1024, 500, 1);
      await m.conteudo(htmlDestaque(icone, telas.inicio, telas.graficos, LOJA.destaque));
      await writeFile(join(pasta, "destaque-1024x500.jpg"), Buffer.from(await m.foto("jpeg"), "base64"));
      await m.fechar();
      console.log("loja/pt/destaque-1024x500.jpg");
    }
  }
  if (!conjuntos.length || conjuntos.includes("readme")) {
    const pasta = join(RAIZ, "docs");
    await mkdir(pasta, { recursive: true });
    for (const [i, [arq, cena, tema, w, h, escala]] of README.entries()) {
      if (quais.length && !quais.includes(i + 1)) continue;
      await writeFile(join(pasta, arq), Buffer.from(await fotografar(cr, base, cena, tema, w, h, escala), "base64"));
      console.log("docs/" + arq);
    }
  }
} finally { await cr.fechar(); srv.close(); }
