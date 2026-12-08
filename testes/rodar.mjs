// Testes do Caixinhas: abre o app de verdade num Chrome sem janela e confere o que cada teste pede.
// Uso: node testes/rodar.mjs ["parte do nome"]        (prints em testes/prints/)
// Não usa nenhuma biblioteca: fala com o Chrome pelo protocolo DevTools com o WebSocket do próprio Node.
import { createServer } from "node:http";
import { readFile, mkdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { abrirChrome } from "./chrome.mjs";

const RAIZ = fileURLToPath(new URL("../", import.meta.url));
const PRINTS = join(RAIZ, "testes", "prints");
const TIPOS = { ".woff2": "font/woff2", ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

function servir() {
  const srv = createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p.endsWith("/")) p += "index.html";
    const f = resolve(RAIZ, "." + p);
    if (!f.startsWith(resolve(RAIZ))) { res.writeHead(403); return res.end(); }
    if (Number(process.env.CX_DEMORA) > 0) await espera(Number(process.env.CX_DEMORA)); // CX_DEMORA=ms: servidor lento (acha esperas frágeis)
    try { const d = await readFile(f); res.writeHead(200, { "content-type": TIPOS[extname(f)] || "application/octet-stream", "cache-control": "no-store" }); res.end(d); }
    catch { res.writeHead(404); res.end(); }
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}

// Cada teste ganha uma página com armazenamento próprio (começa sempre do zero).
// CX_LENTO=N (ex.: 8) deixa o processador da página N vezes mais lento: simula um servidor ocupado, para achar esperas frágeis.
async function novaPagina(cr, base, movimento = false, nativo = false, largura = 360, altura = 780) {
  const { browserContextId } = await cr.enviar("Target.createBrowserContext");
  const { targetId } = await cr.enviar("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await cr.enviar("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p) => cr.enviar(m, p, sessionId);
  const erros = [];
  cr.ouvintes.add((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") erros.push("exceção: " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") erros.push("console.error: " + m.params.args.map((a) => a.value ?? a.description).join(" "));
  });
  await s("Runtime.enable"); await s("Page.enable");
  await s("Emulation.setDeviceMetricsOverride", { width: largura, height: altura, deviceScaleFactor: 1, mobile: true });
  // por padrão os testes rodam com "reduzir movimento" ligado: os valores aparecem prontos, sem esperar animação
  await s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: movimento ? "no-preference" : "reduce" }] });
  if (Number(process.env.CX_LENTO) > 1) await s("Emulation.setCPUThrottlingRate", { rate: Number(process.env.CX_LENTO) });
  if (nativo) await s("Page.addScriptToEvaluateOnNewDocument", { source: `(${capacitorFalso})()` }); // finge o app Android
  await s("Page.navigate", { url: `${base}/index.html` });
  await espera(700);
  for (const fim = Date.now() + 5000; Date.now() < fim; await espera(50)) { // num servidor ocupado a primeira abertura pode passar dos 700 ms
    const r = await s("Runtime.evaluate", { expression: "document.readyState === 'complete' && !!window.TemaCx", returnByValue: true }).catch(() => null);
    if (r && r.result && r.result.value) break;
  }
  const avaliar = async (fn, ...args) => {
    const r = await s("Runtime.evaluate", { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error("na página: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const p = {
    erros, avaliar, espera,
    clicar: async (sel) => { const ok = await avaliar((q) => { const e = document.querySelector(q); if (!e) return false; e.click(); return true; }, sel); if (!ok) throw new Error("não achei para clicar: " + sel); await espera(120); },
    digitar: (sel, txt) => avaliar((q, v) => { const e = document.querySelector(q); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); }, sel, txt),
    texto: (sel) => avaliar((q) => { const e = document.querySelector(q); return e ? e.textContent.replace(/\s+/g, " ").trim() : null; }, sel),
    visivel: (sel) => avaliar((q) => { const e = document.querySelector(q); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }, sel),
    // espera a condição (uma função da página) ficar verdadeira, sem tempo fixo: devolve o último valor (até 5 s)
    ate: async (fn, ...args) => { let v; for (const fim = Date.now() + 5000; Date.now() < fim; await espera(50)) { try { v = await avaliar(fn, ...args); } catch (e) { v = undefined; } if (v) return v; } return v; },
    // recarrega e espera o documento novo terminar de carregar (a página velha tem a marca __velha; a nova, não)
    recarregar: async () => {
      await avaliar(() => { window.__velha = true; location.reload(); }).catch(() => {}); await espera(700);
      await p.ate(() => !window.__velha && document.readyState === "complete");
    },
    aba: async (t) => { await avaliar((x) => { location.hash = "#" + x; }, t); await espera(200); },
    // 2.4: os Gráficos moram no Mês (posição Gráficos da chave): com ela à vista, a tela é "graficos"
    abaAtual: () => avaliar(() => { const t = [...document.querySelectorAll(".view")].find((v) => !v.hidden).id.slice(2); const g = document.getElementById("mesPGraf"); return t === "mes" && g && !g.hidden ? "graficos" : t; }),
    tamanho: (w, h) => s("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: true }),
    // liga ou desliga o "reduzir movimento" do aparelho no meio do teste
    reduzir: (sim) => s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: sim ? "reduce" : "no-preference" }] }),
    // muda o modo claro/escuro do "sistema" no meio do teste (mantém o "reduzir movimento" da página)
    modoSistema: (escuro) => s("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: movimento ? "no-preference" : "reduce" }, { name: "prefers-color-scheme", value: escuro ? "dark" : "light" }] }),
    // roda um trecho antes do app em cada carregamento seguinte (ex.: ligar um gancho de teste que precisa existir na abertura)
    injetar: (src) => s("Page.addScriptToEvaluateOnNewDocument", { source: src }),
    print: async (nome, inteira) => {
      await mkdir(PRINTS, { recursive: true });
      const d = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: !!inteira });
      await writeFile(join(PRINTS, nome + ".png"), Buffer.from(d.data, "base64"));
    },
    fechar: () => cr.enviar("Target.disposeBrowserContext", { browserContextId }),
  };
  return p;
}

const igual = (a, b, msg) => { if (a !== b) throw new Error(`${msg}: esperava ${JSON.stringify(b)}, veio ${JSON.stringify(a)}`); };
const certo = (v, msg) => { if (!v) throw new Error(msg); };
const lancar = async (p, valor, oQue) => { await p.clicar("#fab"); await p.digitar("#gValor", String(valor)); await p.digitar("#gDesc", oQue); await p.clicar("#gBtn"); };
// aperta uma tecla como um teclado físico: o evento nasce no elemento com foco e sobe até o document.
// Devolve false se o app chamou preventDefault (o atalho agiu e a tecla não chega ao campo).
const tecla = (p, key, extra = {}) => p.avaliar((key, extra) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", Object.assign({ key, bubbles: true, cancelable: true }, extra))), key, extra);
// 2.4: a lista do Mês (busca, filtros) mora na posição Lançamentos da chave do Mês: abre e confere que está à vista
const abrirLancT = async (p) => { await p.clicar('#mesChave [data-aba="lanc"]'); await p.espera(150); certo(await p.visivel("#mesLista"), "a lista do Mês à vista (Lançamentos)"); };
const calc = async (p, qual) => { await p.aba("calc"); await p.clicar('[data-calc="' + qual + '"]'); };
// Android de mentira: roda dentro da página antes do app (testes com { nativo: true }). Guarda o que o app pediu em window.__nativo.
// A "pasta" e a permissão ficam no localStorage para sobreviver a um recarregar.
function capacitorFalso() {
  const ler = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
  const N = (window.__nativo = { chamadas: [], voltar: null, urlAberta: null, minimizou: 0, pediu: 0, responder: "granted", agendadas: [], barras: [], ordem: [] });
  // "__launch" no localStorage = endereço com que o Android abriu o app (o toque no widget com o app fechado).
  // Como no Capacitor: getLaunchUrl devolve sempre o mesmo endereço (até num recarregar ou ao voltar de outra página), e o
  // appUrlOpen da abertura fica guardado até alguém ouvir e sai uma vez só por abertura do app. Uma abertura do app = uma
  // sessão da WebView (sessionStorage); abrir o app do zero nos testes limpa o sessionStorage.
  const abertura = () => ler("__launch", null);
  const recarga = () => { try { if (sessionStorage.getItem("__urlEntregue")) return true; sessionStorage.setItem("__urlEntregue", "1"); return false; } catch (e) { return false; } };
  window.Capacitor = { isNativePlatform: () => true, Plugins: {
    App: {
      addListener: (ev, fn) => {
        if (ev === "backButton") N.voltar = fn;
        if (ev === "appUrlOpen") { N.urlAberta = fn; const u = abertura(); if (u && !recarga()) setTimeout(() => fn({ url: u }), 0); }
        return Promise.resolve({ remove() {} });
      },
      getLaunchUrl: async () => { const u = abertura(); return u ? { url: u } : {}; },
      minimizeApp: async () => { N.minimizou++; },
    },
    // o plugin de barras do sistema do próprio Capacitor: anota cada estilo pedido (e se a página já estava à vista na hora)
    // "ordem" junta o SystemBars e a cor da janela, para conferir quem veio por último
    SystemBars: { setStyle: async (o) => { N.barras.push({ style: o && o.style, bar: o && o.bar, corpo: !!document.body }); N.ordem.push("barras:" + (o && o.style)); } },
    Caixinhas: {
      corDaJanela: async (a) => { N.ordem.push("janela:" + (a && a.cor)); },
      widget: async (a) => { N.chamadas.push(["widget", JSON.parse(JSON.stringify(a))]); },
      compartilhar: async (a) => { N.chamadas.push(["compartilhar", a]); },
      aparelho: async () => ({ marca: "tst1" }),
      // "__escolha" no localStorage = o que o seletor do Android devolve (com "sub", o plugin achou ou criou a subpasta do app)
      escolherPastaBackup: async () => ler("__escolha", { uri: "content://pasta-de-teste", nome: "Backup" }),
      listarBackups: async (a) => { N.chamadas.push(["listarBackups", { uri: a.uri, sub: a.sub }]); return { backups: Object.keys(ler("__pasta", {})).map((n) => ({ doc: n, nome: n, modificado: 0 })) }; },
      lerBackup: async ({ doc }) => ({ texto: ler("__pasta", {})[doc] }),
      // "__devolve" = o que a gravação responde (ex.: { sub } quando o plugin recriou a subpasta apagada)
      gravarBackup: async (a) => {
        N.chamadas.push(["gravarBackup", { nome: a.nome, grupo: a.grupo, manter: a.manter, uri: a.uri, sub: a.sub }]);
        const o = ler("__pasta", {}); o[a.nome] = a.texto;
        Object.keys(o).filter((n) => n.endsWith(a.grupo)).sort().reverse().slice(a.manter).forEach((n) => delete o[n]);
        localStorage.setItem("__pasta", JSON.stringify(o));
        return ler("__devolve", undefined);
      },
    },
    LocalNotifications: {
      checkPermissions: async () => ({ display: ler("__perm", "prompt") }),
      requestPermissions: async () => { N.pediu++; localStorage.setItem("__perm", JSON.stringify(N.responder)); return { display: N.responder }; },
      getPending: async () => ({ notifications: N.agendadas.map((n) => ({ id: n.id })) }),
      cancel: async ({ notifications }) => { const ids = notifications.map((n) => n.id); N.agendadas = N.agendadas.filter((n) => !ids.includes(n.id)); },
      schedule: async ({ notifications }) => { N.agendadas.push(...notifications.map((n) => ({ id: n.id, title: n.title, body: n.body, at: new Date(n.schedule.at).getTime() }))); return { notifications }; },
    },
  } };
}
// Projeto Android como o "npx cap add android" deixa (modelo do Capacitor 8 com o identificador do app), numa pasta temporária.
// Serve para rodar scripts/plugin-android.mjs sem o Android instalado. Devolve a pasta android/app.
async function projetoAndroidFalso(pasta) {
  const app = join(pasta, "android", "app");
  const arquivos = {
    "src/main/java/com/joah/caixinhas/MainActivity.java": "package com.joah.caixinhas;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n",
    "src/main/AndroidManifest.xml": `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:supportsRtl="true"
        android:theme="@style/AppTheme">

        <activity
            android:name=".MainActivity"
            android:launchMode="singleTask"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths"></meta-data>
        </provider>
    </application>

    <!-- Permissions -->

    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`,
    "build.gradle": `apply plugin: 'com.android.application'

android {
    namespace = "com.joah.caixinhas"
    compileSdk = rootProject.ext.compileSdkVersion
    defaultConfig {
        applicationId "com.joah.caixinhas"
        minSdkVersion rootProject.ext.minSdkVersion
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "1.0"
        testInstrumentationRunner "androidx.test.runner.AndroidJUnitRunner"
        aaptOptions {
            ignoreAssetsPattern = '!.svn:!.git:!.ds_store:!*.scc:.*:!CVS:!thumbs.db:!picasa.ini:!*~'
        }
    }
    buildTypes {
        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}
`,
    "src/main/res/values/strings.xml": `<?xml version='1.0' encoding='utf-8'?>
<resources>
    <string name="app_name">Orolon Caixinhas</string>
    <string name="title_activity_main">Orolon Caixinhas</string>
    <string name="package_name">com.joah.caixinhas</string>
    <string name="custom_url_scheme">com.joah.caixinhas</string>
</resources>
`,
    "src/main/res/xml/file_paths.xml": `<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n    <external-path name="my_images" path="." />\n    <cache-path name="my_cache_images" path="." />\n</paths>\n`,
  };
  for (const [f, t] of Object.entries(arquivos)) { const p = join(app, f); await mkdir(join(p, ".."), { recursive: true }); await writeFile(p, t); }
  return app;
}
// estado com contas em datas relativas a hoje: fatura amanhã, fixo em 3 dias, e casos que não devem aparecer
const semearContas = (p) => p.avaliar(() => {
  const pad = (n) => String(n).padStart(2, "0"), mesDe = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1);
  const em = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
  const hoje = new Date(), antes = new Date(hoje.getFullYear(), hoje.getMonth() - 2, 1);
  const fixo = (id, desc, valor, forma, d, pulados) => ({ id, desc, valor, caixinha: "a", forma, dia: d.getDate(), desde: mesDe(hoje), pulados: pulados || [] });
  localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Contas", cor: "#9C9BF5" }], limitesPadrao: { a: 1000 },
    cartoes: [{ id: "k1", nome: "Nubank", fecha: em(1).getDate() > 5 ? em(1).getDate() - 5 : 1, vence: em(1).getDate() }, { id: "k2", nome: "Vazio", fecha: 1, vence: em(2).getDate() }],
    compras: [{ id: "c1", cartao: "k1", desc: "Streaming", valorParcela: 44.9, parcelas: 0, inicio: mesDe(antes), dono: "" }],
    fixos: [fixo("f1", "Internet", 100, "Pix", em(3)), fixo("f2", "Netflix", 40, "Crédito", em(3)), fixo("f3", "Academia", 90, "Pix", em(2), [mesDe(em(2))]), fixo("f4", "Seguro", 70, "Pix", em(10))] }));
});
const animando = (p) => p.avaliar(() => document.getAnimations().filter((a) => a.playState === "running").length);
// aporta na meta cujo cartão contém o nome dado
// 2.4: o aporte fica na folha da meta (#folhaMeta): toca a meta na lista, digita e toca Aportar
const aportar = (p, nome, valor) => p.avaliar((nome, valor) => { const c = [...document.querySelectorAll("#metasLista .meta-card")].find((x) => x.textContent.includes(nome)); c.click();
  const f = document.querySelector("#folhaMeta"); if (f.hidden) throw new Error("a folha da meta não abriu"); f.querySelector('input[inputmode="decimal"]').value = valor; f.querySelector('[data-act="meta-aportar"]').click(); }, nome, String(valor));
const cartaoMeta = (p, nome) => p.avaliar((nome) => { const c = [...document.querySelectorAll("#metasLista .meta-card")].find((x) => x.textContent.includes(nome)); return c ? c.textContent.replace(/\s+/g, " ") : ""; }, nome);
const comExemplo = async (p) => { await p.clicar('[data-act="onb-exemplo"]'); await p.espera(200); };
// importa um backup pelo mesmo caminho da pessoa (Ajustes › Dados › Importar backup › Substituir); obj pode ser texto
const importarBackup = async (p, obj) => {
  await p.aba("ajustes/dados");
  await p.avaliar((txt) => { const i = document.querySelector("#impFile"), dt = new DataTransfer(); dt.items.add(new File([txt], "backup.json", { type: "application/json" })); i.files = dt.files; i.dispatchEvent(new Event("change", { bubbles: true })); }, typeof obj === "string" ? obj : JSON.stringify(obj));
  certo(await p.ate(() => !!document.querySelector('#impConfirm [data-act="imp-ok"]')), "a importação não pediu confirmação: " + await p.texto("#impConfirm"));
  await p.clicar('[data-act="imp-ok"]'); await p.espera(250);
};
const guardado = (p) => p.avaliar(() => JSON.parse(localStorage.getItem("caixinhas-orologia-v1")));
// Pasta do backup no PC: a janela de escolher pasta não abre sem pessoa, então os testes usam a pasta particular do navegador,
// que tem os mesmos comandos. "caminho" = subpastas a partir dela. SUBPASTA é a pasta que o app cria no lugar escolhido.
const SUBPASTA = "Orolon Caixinhas";
// o que há na pasta (pastas terminam em "/"), em ordem; null se ela não existe
const pastaPC = (p, caminho = []) => p.avaliar(async (caminho) => {
  try { let d = await navigator.storage.getDirectory(); for (const n of caminho) d = await d.getDirectoryHandle(n);
    const r = []; for await (const [n, h] of d.entries()) r.push(h.kind === "directory" ? n + "/" : n); return r.sort(); } catch (e) { return null; }
}, caminho);
const lerPC = (p, caminho, nome) => p.avaliar(async (caminho, nome) => { try { let d = await navigator.storage.getDirectory(); for (const n of caminho) d = await d.getDirectoryHandle(n); return await (await (await d.getFileHandle(nome)).getFile()).text(); } catch (e) { return null; } }, caminho, nome);
const criarPC = (p, caminho, nome, texto) => p.avaliar(async (caminho, nome, texto) => { let d = await navigator.storage.getDirectory(); for (const n of caminho) d = await d.getDirectoryHandle(n, { create: true }); if (nome) { const w = await (await d.getFileHandle(nome, { create: true })).createWritable(); await w.write(texto); await w.close(); } }, caminho, nome, texto);
// o seletor de pastas devolve a pasta do caminho dado
const seletorPC = (p, caminho = []) => p.avaliar((caminho) => { window.showDirectoryPicker = async () => { let d = await navigator.storage.getDirectory(); for (const n of caminho) d = await d.getDirectoryHandle(n, { create: true }); return d; }; }, caminho);
const arqHoje = (p) => p.avaliar(() => { const d = new Date(); return "caixinhas-backup-" + d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") + ".json"; });
// com um gasto lançado (o primeiro arquivo sai na hora), escolhe a pasta pelo botão dos Ajustes
const escolherPastaPC = async (p, caminho) => { await seletorPC(p, caminho); await p.clicar('[data-act="onb-skip"]'); await lancar(p, 50, "Cinema"); await p.aba("ajustes/dados"); await p.clicar('[data-act="bkp-pasta"]'); await p.espera(600); };
// texto canônico (chaves em ordem): compara dados sem depender da ordem das chaves
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((c) => [c, x[c]])) : x));
// confere que cada campo do backup voltou igual depois da importação. O app só pode ter acrescentado o que é dele:
// campos que faltavam (com o valor de fábrica) e os gastos fixos que ele lança sozinho (com fixoId), no fim da lista do mês.
const conferirIntacto = (antes, depois, nome) => {
  for (const k of Object.keys(antes)) {
    if (k !== "meses") { igual(canon(depois[k]), canon(antes[k]), `${nome}: campo ${k}`); continue; }
    for (const mk of Object.keys(antes.meses)) {
      const a = antes.meses[mk], d = depois.meses[mk];
      certo(d, `${nome}: o mês ${mk} sumiu`);
      for (const c of Object.keys(a)) {
        if (c !== "gastos") { igual(canon(d[c]), canon(a[c]), `${nome}: ${mk}.${c}`); continue; }
        igual(canon(d.gastos.slice(0, a.gastos.length)), canon(a.gastos), `${nome}: gastos de ${mk}`);
        certo(d.gastos.slice(a.gastos.length).every((g) => g.fixoId), `${nome}: ${mk} ganhou gastos que não são fixos`);
      }
    }
    for (const mk of Object.keys(depois.meses).filter((m) => !(m in antes.meses))) certo((depois.meses[mk].gastos || []).every((g) => g.fixoId), `${nome}: mês ${mk} novo com gastos que não são fixos`);
  }
};
const varCss = (p, nome) => p.avaliar((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toUpperCase(), nome);
const lerTemaGuardado = (p) => p.avaliar(() => JSON.parse(localStorage.getItem("caixinhas-orologia-tema") || "{}"));
// cola um tema na Aparência (Colar tema → Importar)
const colarTema = async (p, tema) => {
  await p.aba("ajustes/aparencia");
  await p.clicar('[data-tm="colar"]');
  await p.digitar("#temaCola", typeof tema === "string" ? tema : JSON.stringify(tema));
  await p.clicar('[data-tm="importar"]');
};
// o JSON que o app exporta do tema ativo ("Baixar .json" também mostra o texto)
const temaExportado = async (p) => { await p.aba("ajustes/aparencia"); await p.clicar('[data-tm="baixar"]'); await p.espera(200); return JSON.parse(await p.avaliar(() => document.querySelector("#temaTxt").value)); };
// a mesma conta do app para o brilho derivado (destaque misturado 35% com o fundo)
const misturar = (a, b, t) => "#" + [1, 3, 5].map((i) => { const x = parseInt(a.substr(i, 2), 16), y = parseInt(b.substr(i, 2), 16); return ("0" + Math.round(x + (y - x) * t).toString(16)).slice(-2); }).join("").toUpperCase();
// cores computadas de um elemento, com o fundo e a borda (translúcidos) compostos sobre --bg; contraste pela conta do app
const coresSobreFundo = (p, sel) => p.avaliar((sel) => {
  const lerCor = (s) => {
    let m = /^rgba?\(([^)]+)\)/.exec(s);
    if (m) { const v = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [v[0], v[1], v[2], v.length > 3 ? v[3] : 1]; }
    m = /^color\(srgb ([^)]+)\)/.exec(s);
    if (m) { const v = m[1].split(/[ /]+/).filter(Boolean).map(Number); return [v[0] * 255, v[1] * 255, v[2] * 255, v.length > 3 ? v[3] : 1]; }
    throw new Error("cor que não sei ler: " + s);
  };
  const hex = (c) => "#" + c.slice(0, 3).map((v) => ("0" + Math.round(Math.max(0, Math.min(255, v))).toString(16)).slice(-2)).join("");
  const sobre = (c, f) => c.slice(0, 3).map((v, i) => v * c[3] + f[i] * (1 - c[3]));
  const bg = lerCor(getComputedStyle(document.body).backgroundColor);
  const e = document.querySelector(sel); if (!e) throw new Error("não achei " + sel);
  const cs = getComputedStyle(e);
  const fundo = sobre(lerCor(cs.backgroundColor), bg), borda = sobre(lerCor(cs.borderTopColor), bg), texto = lerCor(cs.color);
  const C = window.TemaCx.contraste;
  return { bg: hex(bg), fundo: hex(fundo), borda: hex(borda), cBorda: C(hex(borda), hex(bg)), cFundo: C(hex(fundo), hex(bg)), cTexto: C(hex(texto), hex(fundo)) };
}, sel);

// 2.1 (Pessoas): estado com um cartão (fecha 1, vence 10) mais o que for dado; abre o Cartão no mês atual
const pad2 = (n) => String(n).padStart(2, "0");
const mesAtual = (d = 0) => { const h = new Date(); const x = new Date(h.getFullYear(), h.getMonth() + d, 1); return x.getFullYear() + "-" + pad2(x.getMonth() + 1); };
const hojeIso = () => { const h = new Date(); return h.getFullYear() + "-" + pad2(h.getMonth() + 1) + "-" + pad2(h.getDate()); };
const comPessoas = async (p, extra = {}) => {
  await p.avaliar((e) => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(Object.assign({ onboarded: true, guiaVisto: true,
    caixinhas: [{ id: "a", nome: "Contas", cor: "#9C9BF5" }], limitesPadrao: { a: 1000 }, cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }] }, e))), extra);
  await p.recarregar(); await p.aba("cartao");
};
const escolher = (p, sel, v) => p.avaliar((q, v) => { const e = document.querySelector(q); if (!e) throw new Error("não achei " + q); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, sel, v);
const marcar = (p, sel, sim = true) => p.avaliar((q, v) => { const e = document.querySelector(q); if (!e) throw new Error("não achei " + q); e.checked = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); }, sel, sim);
const enviar = async (p, sel) => { await p.avaliar((q) => document.querySelector(q).requestSubmit(), sel); await p.espera(150); };
const linhaPessoa = (p, nome) => p.avaliar((n) => { const e = [...document.querySelectorAll("#pessoasLista .item")].find((x) => x.dataset.pessoa === n); return e ? e.textContent.replace(/\s+/g, " ").trim() : null; }, nome);
const partesNaTela = (p) => p.avaliar(() => [...document.querySelectorAll("#gPartes input[data-parte-v]")].filter((i) => !i.disabled).map((i) => Number(i.value.replace(/\./g, "").replace(",", "."))));
// 2.2: a compra no cartão é lançada pela folha de lançar, em Crédito (abre a folha se ainda não estiver aberta)
const lancarCompra = async (p, desc, valor, parc = 1) => {
  if (!(await p.visivel("#folhaGasto"))) await p.clicar("#fab");
  await p.digitar("#gValor", valor); await p.digitar("#gDesc", desc);
  await escolher(p, "#gForma", "Crédito"); await p.digitar("#gParc", String(parc)); await escolher(p, "#gFatura", mesAtual());
};
const fecharFolhaT = (p) => p.clicar('.folha-topo [data-act="folha-fechar"]');
// 2.4: Editar, Encerrar e Apagar ficam na folha da compra: toca a linha da compra (abrindo a seção recolhida dela, se preciso) e confere a folha
const verCompraT = async (p, id) => {
  await p.avaliar((id) => { const bs = [...document.querySelectorAll('[data-act="ver-compra"]')].filter((b) => b.dataset.id === id); let b = bs.find((x) => x.checkVisibility());
    if (!b && bs[0]) { for (let d = bs[0].closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true; b = bs[0]; }
    if (!b) throw new Error("sem linha da compra " + id); b.click(); }, id);
  await p.espera(120);
  certo(await p.visivel("#folhaCompra"), "a folha da compra " + id + " devia abrir");
};
// 2.4: abre uma seção recolhida (Mais do cartão) e confere que ela está à vista antes de ler
const abrirT = async (p, id) => { await p.avaliar((id) => { document.getElementById(id).open = true; }, id); await p.espera(60); certo(await p.visivel("#" + id + " > .inner"), id + " devia abrir"); };

const TESTES = {
  "Os dados ficam só no aparelho, mesmo com um objeto de conta injetado na página": async (p) => {
    // objeto que um ambiente hospedado antigo injetava na página; o app não pode mais usá-lo para nada
    const nomeObj = ["cl", "aude"].join("");
    await p.injetar(`(() => {
      const ch = window.__contaFalsa = [];
      const doc = (id) => ({ set: async (d) => { ch.push(["set", id]); }, delete: async () => { ch.push(["delete", id]); } });
      const banco = { collection: (c) => { ch.push(["collection", c]); return { doc, onSnapshot: (ok) => { ch.push(["onSnapshot"]); setTimeout(() => ok({ metadata: { fromCache: false }, empty: true, docChanges: () => [] }), 0); return () => {}; } }; } };
      const usuario = { id: async () => "u1" };
      const downloads = { save: async (o) => { ch.push(["save", o.filename]); } };
      window[${JSON.stringify(nomeObj)}] = { use: async (n) => { ch.push(["use", n]); return n === "db" ? banco : n === "user" ? usuario : n === "downloads" ? downloads : null; } };
      window.__baixados = [];
      const clique = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__baixados.push(this.download); return; } return clique.call(this); };
    })();`);
    await p.recarregar(); await p.espera(300);
    igual(await p.texto("#syncTxt"), "Salvo no aparelho", "indicador ao abrir");
    await comExemplo(p);
    await lancar(p, 12.34, "Pão da esquina"); await p.espera(300);
    const dados = await guardado(p);
    certo(Object.values(dados.meses).some((m) => (m.gastos || []).some((g) => g.descricao === "Pão da esquina" && g.valor === 12.34)), "o lançamento devia estar no localStorage (caixinhas-orologia-v1)");
    igual(await p.texto("#syncTxt"), "Salvo no aparelho", "indicador depois de lançar");
    await p.aba("ajustes/dados");
    await p.clicar('[data-act="exp"]'); await p.espera(300);
    const baixados = await p.avaliar(() => window.__baixados);
    certo(baixados.length === 1 && /^caixinhas-backup-\d{4}-\d{2}-\d{2}\.json$/.test(baixados[0]), "o backup devia sair pelo download do navegador: " + JSON.stringify(baixados));
    certo(!!(await p.avaliar(() => localStorage.getItem("caixinhas-orologia-backup"))), "o download do navegador marca o backup como feito");
    certo(!/conta/i.test(await p.texto("#ajOnde")), "o texto de onde ficam os dados não fala em conta");
    igual(JSON.stringify(await p.avaliar(() => window.__contaFalsa)), "[]", "o app não devia chamar nada do objeto injetado");
  },
  "primeira abertura mostra as boas-vindas e o botão Lançar": async (p) => {
    certo(await p.visivel("#inOnb .onb"), "boas-vindas não apareceram");
    certo(await p.visivel("#fab"), "botão Lançar não apareceu");
    certo(!(await p.visivel("#folhaGasto")), "a folha não devia abrir sozinha");
    await p.print("01-primeira-abertura");
  },
  "Início mostra a sobra, o arco e as caixinhas com ícone": async (p) => {
    await comExemplo(p);
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra do mês");
    certo(await p.visivel("#inResumo #arco"), "o arco não apareceu");
    igual(await p.avaliar(() => document.querySelectorAll("#inCx .n-bloco[data-cx] .cxi svg").length), 3, "caixinhas com ícone no Início");
    await p.print("02-inicio", true);
  },
  "Barra do celular tem 4 abas e o + no meio; Ajustes fica na engrenagem": async (p) => {
    await comExemplo(p);
    igual(await p.avaliar(() => [...document.querySelectorAll(".tabs a[data-tab]")].map((a) => a.dataset.tab).join(",")), "inicio,mes,cartao,metas", "abas na barra");
    igual(await p.avaliar(() => !!document.querySelector(".tabs #fab")), true, "o + devia ficar dentro da barra");
    igual(await p.avaliar(() => [...document.querySelector(".tabs nav").children].map((e) => (e.id === "fab" ? "+" : e.dataset.tab)).join(",")), "inicio,mes,+,cartao,metas", "ordem da barra");
    certo(await p.visivel("header.top #btnAjustes"), "a engrenagem não está no topo");
    await p.clicar("#btnAjustes");
    igual(await p.abaAtual(), "ajustes", "a engrenagem leva aos Ajustes");
    igual(await p.avaliar(() => document.querySelector("#btnAjustes").getAttribute("aria-current")), "page", "engrenagem marcada nos Ajustes");
    igual(await p.avaliar(() => document.querySelectorAll('.tabs a[aria-current="page"]').length), 0, "nenhuma aba da barra marcada nos Ajustes");
    await p.clicar("#fab");
    certo(await p.visivel("#folhaGasto"), "o + devia abrir a folha de lançar");
  },
  "Arco do Início tem um pedaço por caixinha com gasto e o marcador de hoje": async (p) => {
    await comExemplo(p);
    const comGasto = await p.avaliar(() => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      return [...new Set(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses[k].gastos.filter((g) => g.valor > 0).map((g) => g.caixinha))].sort().join(",");
    });
    igual(comGasto, "diaadia,lazer", "caixinhas com gasto no exemplo");
    igual(await p.avaliar(() => [...document.querySelectorAll("#arco .arco-seg")].map((s) => s.dataset.cx).sort().join(",")), comGasto, "um pedaço do arco por caixinha com gasto");
    // o tamanho de cada pedaço segue o gasto sobre o limite total (gastos de Lazer 179,90 e Dia a dia 89,40, mais as parcelas do cartão, 111,40, em Lazer, de 1.500)
    const comp = await p.avaliar(() => Object.fromEntries([...document.querySelectorAll("#arco .arco-seg")].map((s) => [s.dataset.cx, s.getTotalLength()])));
    const trilha = await p.avaliar(() => document.querySelector("#arco .arco-trilha").getTotalLength());
    certo(Math.abs((comp.lazer + comp.diaadia) / trilha - 380.7 / 1500) < 0.02, "o arco aceso devia ser 25% da trilha: " + JSON.stringify(comp) + " de " + trilha);
    certo(comp.lazer > comp.diaadia * 1.7, "o pedaço do Lazer devia ser o dobro do Dia a dia: " + JSON.stringify(comp));
    certo(await p.visivel("#arcoHoje"), "o marcador de hoje não apareceu");
    const ang = await p.avaliar(() => parseFloat(/rotate\(([-\d.]+)/.exec(document.querySelector("#arcoHoje").getAttribute("transform") || "")?.[1]));
    const esperado = await p.avaliar(() => { const d = new Date(); return (d.getDate() / new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()) * 180; });
    certo(Math.abs(ang - esperado) < 0.5, "o marcador de hoje devia estar em " + esperado + "° e está em " + ang + "°");
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra no centro do arco");
    certo(/^R\$ [\d.]+,\d\d$/.test(await p.texto("#inDia")), "valor por dia: " + await p.texto("#inDia"));
    igual(await p.avaliar(() => document.querySelectorAll("#inCx .n-bloco[data-cx]").length), 3, "blocos das caixinhas");
  },
  "Ritmo do mês: abaixo e acima": async (p) => {
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 1500 } })));
    await p.recarregar();
    const ideal = await p.avaliar(() => { const d = new Date(); return Math.round((1500 * d.getDate()) / new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()); });
    // 2.3: o ritmo saiu do Início e fica nos Gráficos; o Início leva até lá pela linha de links
    igual(await p.avaliar(() => !!document.querySelector("#v-inicio #inRitmo, #v-inicio #chipRitmo")), false, "o ritmo não fica no Início");
    await p.clicar('#inLinks [data-go="graficos"]');
    igual(await p.abaAtual(), "graficos", "o link Gráficos do Início leva aos Gráficos");
    igual(await p.texto("#gRitmoChip"), "R$ " + ideal.toLocaleString("pt-BR") + " abaixo do ritmo", "nada gasto: abaixo do ritmo pelo ideal de hoje");
    certo(await p.visivel("#gRitmo svg"), "o gráfico do ritmo não apareceu");
    await lancar(p, 2000, "Notebook");
    await p.aba("graficos");
    igual(await p.texto("#gRitmoChip"), "R$ " + (2000 - ideal).toLocaleString("pt-BR") + " acima do ritmo", "gasto maior que o ritmo do dia: acima");
    const ruim = await p.avaliar(() => [...document.querySelectorAll("#gRitmo, #gRitmo *")].flatMap((e) => [...e.attributes].map((a) => a.value)).filter((v) => /NaN|undefined|Infinity/.test(v)));
    igual(ruim.join(" | "), "", "atributos quebrados no gráfico do ritmo");
  },
  "Início aguenta valores e nomes grandes": async (p) => {
    const semear = (sinal) => p.avaliar((sinal) => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      const cores = ["#9C9BF5", "#E3C98A", "#C9A6F5", "#8FD3B4", "#F2A48A", "#8FB8F5"];
      const caixinhas = Array.from({ length: 12 }, (_, i) => ({ id: "c" + i, nome: i === 2 ? "Supermercado, padaria e feiras" : "Caixinha " + (i + 1), cor: cores[i % cores.length] }));
      const limitesPadrao = Object.fromEntries(caixinhas.map((c) => [c.id, 0]));
      const gastos = [{ id: "g1", valor: 100, descricao: "Sem limite", caixinha: "c1", forma: "Pix", data: k + "-01" }];
      if (sinal > 0) limitesPadrao.c0 = 1234667.89; // sobra total de 1.234.567,89, com a c1 negativa
      else gastos.push({ id: "g2", valor: 1234467.89, descricao: "Casa", caixinha: "c0", forma: "Pix", data: k + "-01" }); // sobra total de -1.234.567,89
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas, limitesPadrao, meses: { [k]: { gastos } } }));
    }, sinal);
    await p.tamanho(320, 640);
    for (const [sinal, txt] of [[1, "R$ 1.234.567,89"], [-1, "-R$ 1.234.567,89"]]) {
      await semear(sinal); await p.recarregar();
      igual(await p.texto("#inSobra"), txt, "sobra grande");
      igual(await p.avaliar(() => "Supermercado, padaria e feiras".length), 30, "nome de 30 letras");
      const m = await p.avaliar(() => {
        const a = document.querySelector("#arco").getBoundingClientRect(), s = document.querySelector("#inSobra").getBoundingClientRect();
        const blocos = [...document.querySelectorAll("#inCx .n-bloco[data-cx]")].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.dataset.cx);
        return { sobra: document.documentElement.scrollWidth - innerWidth, dentro: s.left >= a.left - 0.5 && s.right <= a.right + 0.5 && s.width > 0, larg: [a.left, a.right, s.left, s.right].map(Math.round).join(","), blocos: blocos.join(","), n: document.querySelectorAll("#inCx .n-bloco[data-cx]").length };
      });
      certo(m.sobra <= 0, "o Início passa " + m.sobra + "px da largura");
      certo(m.dentro, "a sobra passa da caixa do arco (arco e sobra: " + m.larg + ")");
      igual(m.blocos, "", "blocos com conteúdo estourando");
      igual(m.n, 12, "doze blocos");
      certo((await p.texto('#inCx .n-bloco[data-cx="c1"]')).includes("passou R$ 100,00"), "a caixinha sem limite com gasto avisa quanto passou");
    }
    await p.print("16-inicio-valores-grandes", true);
  },
  "Início vazio não mostra NaN": async (p) => {
    const casos = [
      ["primeira abertura", null, 0],
      ["backup sem caixinhas (o normalize devolve as de fábrica e o app abre)", { onboarded: true, guiaVisto: true, caixinhas: [], limitesPadrao: {} }, 0],
      ["caixinha sem limite", { onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Avulsos", cor: "#9C9BF5" }], limitesPadrao: { a: 0 } }, 0],
      ["caixinha sem limite com gasto", { onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Avulsos", cor: "#9C9BF5" }], limitesPadrao: { a: 0 }, gasto: 30 }, 1],
    ];
    for (const [nome, estado, pedacos] of casos) {
      if (estado) {
        await p.avaliar((estado) => {
          const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
          if (estado.gasto) estado.meses = { [k]: { gastos: [{ id: "g1", valor: estado.gasto, descricao: "Pão", caixinha: "a", forma: "Pix", data: k + "-01" }] } };
          localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(estado));
        }, estado);
        await p.recarregar();
      }
      const r = await p.avaliar(() => {
        const v = document.querySelector("#v-inicio");
        const attrs = [...v.querySelectorAll("*")].flatMap((e) => [...e.attributes].map((a) => a.value)).filter((x) => /NaN|Infinity|undefined/.test(x));
        return { txt: (v.textContent.match(/.{0,30}(NaN|Infinity|undefined).{0,30}/) || [""])[0], attrs: attrs.join(" | "), segs: document.querySelectorAll("#arco .arco-seg").length };
      });
      igual(r.txt, "", "texto quebrado no Início (" + nome + ")");
      igual(r.attrs, "", "atributos quebrados no Início (" + nome + ")");
      igual(r.segs, pedacos, "pedaços do arco (" + nome + ")");
      certo(await p.visivel("#arco .arco-trilha"), "a trilha do arco devia aparecer (" + nome + ")");
    }
  },
  "Quem vem da 1.9 abre a 2.0 com tudo no lugar": async (p) => {
    await semearContas(p);
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: "g-mare", meus: [{ id: "tmeu1", nome: "Meu roxo", fundo: "#1A1030", card: "#2A1F45", texto: "#F5F0FF", suave: "#B8A8D8", destaque: "#C78BFF", secundaria: "#FFD27A", raio: 16, fonte: "padrao" }] })));
    // PIN 1234 e backup feitos na 1.9 (o PIN no formato que a 1.9 grava: SHA-256 de "sal:pin")
    await p.avaliar(async () => {
      const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("sal19:1234"));
      localStorage.setItem("caixinhas-orologia-pin", JSON.stringify({ h: [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""), salt: "sal19", m: "s", n: 4, tempo: 0 }));
      localStorage.setItem("caixinhas-orologia-backup", JSON.stringify(Date.now()));
    });
    await p.recarregar();
    certo(await p.visivel("#trava"), "com o PIN da 1.9, o app abre travado");
    for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`);
    await p.espera(500);
    igual(await p.visivel("#trava"), false, "o PIN da 1.9 destrava a 2.0");
    igual(await p.avaliar(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()), "#0A1418", "o tema escolhido (Maré) continua aplicado");
    const esperado = await p.avaliar(() => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      const gs = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses[k].gastos;
      return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(1000 - gs.reduce((a, g) => a + g.valor, 0)).replace(/\s/g, " ");
    });
    igual(await p.texto("#inSobra"), esperado, "sobra com os gastos fixos lançados");
    await p.aba("mes");
    certo(await p.visivel("#mesContas"), "a lista das contas está visível no Mês");
    certo((await p.texto("#mesContas")).includes("Internet"), "o fixo continua nas contas do mês (no Mês)");
    await abrirLancT(p);
    certo((await p.texto("#mesLista")).includes("Internet"), "os lançamentos continuam no Mês");
    await p.aba("ajustes/aparencia");
    certo((await p.texto("#temaBox")).includes("Meu roxo"), "o tema próprio continua na Aparência");
    // a chave da 1.9 não tem "leve": visual completo, chave desligada, e nada é reescrito só por abrir
    igual(await p.avaliar(() => document.documentElement.hasAttribute("data-leve") + "|" + document.querySelector("#tgLeve").checked + "|" + document.querySelector("#tgLeveNota").hidden), "false|false|true", "visual leve desligado para quem vem da 1.9");
    igual(await p.avaliar(() => "leve" in JSON.parse(localStorage.getItem("caixinhas-orologia-tema"))), false, "a chave do tema continua sem leve");
    await p.aba("ajustes/dados");
    certo((await p.texto("#ajOnde")).includes("Último backup: hoje"), "a data do último backup da 1.9 continua lida: " + await p.texto("#ajOnde"));
  },
  "Android: quem vem da 1.9 continua com a pasta do backup escolhida": { nativo: true, fn: async (p) => {
    await semearContas(p);
    await p.avaliar(() => { localStorage.setItem("caixinhas-orologia-pasta", JSON.stringify({ uri: "content://pasta-de-teste", nome: "Backup" })); localStorage.setItem("caixinhas-orologia-backup-pasta", JSON.stringify(Date.now() - 3600000)); });
    await p.recarregar(); await p.aba("ajustes/dados"); await p.espera(300);
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “Backup”"), "a pasta escolhida na 1.9 continua: " + await p.texto("#bkpBox"));
  } },
  "Voltar ao app num mês novo atualiza o Início e o widget; quem escolheu outro mês fica nele": { nativo: true, fn: async (p) => {
    // relógio do teste: Date com um deslocamento ajustável (window.__desloc, em ms); document.hidden controlado por window.__oculto
    await p.injetar("(() => { const R = Date; class D extends R { constructor(...a) { if (a.length) super(...a); else super(R.now() + (window.__desloc || 0)); } static now() { return R.now() + (window.__desloc || 0); } } window.Date = D; Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.__oculto }); })();");
    await p.recarregar(); await comExemplo(p);
    const virar = () => p.avaliar(() => {
      window.__oculto = true; document.dispatchEvent(new Event("visibilitychange"));
      const agora = new Date(), alvo = new Date(agora.getFullYear(), agora.getMonth() + 1, 1, 10, 0, 0);
      window.__desloc = alvo.getTime() - Date.now() + (window.__desloc || 0);
      window.__oculto = false; document.dispatchEvent(new Event("visibilitychange"));
      const pad = (n) => String(n).padStart(2, "0");
      return { k: alvo.getFullYear() + "-" + pad(alvo.getMonth() + 1), nome: alvo.toLocaleDateString("pt-BR", { month: "long" }) };
    });
    const widgets = () => p.avaliar(() => window.__nativo.chamadas.filter((x) => x[0] === "widget").map((x) => x[1]));
    // 1) quem estava vendo o mês de hoje acompanha: Início, Mês e Gráficos passam para o mês novo
    let antes = (await widgets()).length;
    const prox = await virar(); await p.espera(300);
    igual((await p.texto("#inResumo .n-mes")).toLowerCase().split(" ")[0], prox.nome.toLowerCase(), "o Início passa para o mês novo ao voltar ao app");
    let ws = await widgets();
    certo(ws.length > antes && ws[ws.length - 1].mes === prox.k, "o widget recebe o mês novo ao voltar ao app: " + JSON.stringify(ws.slice(antes)));
    await p.aba("mes");
    igual((await p.texto("#mesLabel")).toLowerCase().split(" ")[0], prox.nome.toLowerCase(), "o Mês que seguia o mês de hoje também passa");
    // 2) quem escolheu outro mês no Mês fica nele (e o Início, que mostra o mesmo mês, também)
    await p.clicar('#v-mes [data-act="mes-prev"]');
    const escolhido = await p.texto("#mesLabel");
    await p.aba("inicio");
    antes = (await widgets()).length;
    const prox2 = await virar(); await p.espera(300);
    igual(await p.texto("#inResumo .n-mes").then((t) => t.toLowerCase().split(" ")[0]), escolhido.toLowerCase().split(" ")[0], "o mês escolhido continua no Início");
    ws = await widgets();
    certo(ws.length > antes && ws[ws.length - 1].mes === prox2.k, "o widget recebe o mês novo mesmo assim: " + JSON.stringify(ws.slice(antes)));
    await p.aba("mes");
    igual(await p.texto("#mesLabel"), escolhido, "o Mês continua no mês que a pessoa escolheu");
  } },
  "Backup legítimo passa pela limpeza da importação sem mudar nada": async (p) => {
    const casos = [];
    // 1) os exemplos que o próprio app grava
    await comExemplo(p); casos.push(["exemplos do app", await guardado(p)]);
    // 2) o estado de quem vem da 1.9 (o mesmo do teste da atualização), do jeito que estava guardado
    await semearContas(p); casos.push(["estado da 1.9", await guardado(p)]);
    // 3) os dados do script das imagens da loja (a função dados() do próprio script, com o hoje de verdade)
    const fonte = readFileSync(join(RAIZ, "scripts", "prints-loja.mjs"), "utf8");
    const corpo = fonte.slice(fonte.indexOf("function dados() {"), fonte.indexOf("/* ---- o que roda na página antes do app"));
    const h = new Date(); casos.push(["dados das imagens da loja", new Function("HOJE", corpo + "\nreturn dados();")([h.getFullYear(), h.getMonth(), h.getDate()])]);
    // 4) valores estranhos mas legítimos: cor em minúsculas e #RGB, centavos, descrição vazia, gasto de caixinha apagada,
    //    forma removida, parcelas de 1 a 48 e assinatura encerrada, dias de 1 a 31, limites do mês, saldo inicial, entradas
    const hoje = new Date(), pad = (n) => String(n).padStart(2, "0"), cur = hoje.getFullYear() + "-" + pad(hoje.getMonth() + 1);
    const ult = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).getDate(), antes = "2025-02", r2 = (v) => Math.round(v * 100) / 100;
    casos.push(["valores estranhos mas legítimos", {
      v: 1, onboarded: true, guiaVisto: false,
      caixinhas: [{ id: "a", nome: "Casa", cor: "#abcdef", ajuda: "", icone: "casa" }, { id: "b", nome: "Rua", cor: "#abc" }, { id: "c", nome: "Ç ã é — 30 letras de nome aqui!", cor: "#9C9BF5", ajuda: "Para <tudo> & \"aspas\"" }],
      limitesPadrao: { a: 1000, b: 250.55, c: 0 },
      formas: ["Pix", "Vale-refeição"],
      cartoes: Array.from({ length: 31 }, (_, i) => ({ id: "k" + i, nome: "Cartão " + (i + 1), fecha: i + 1, vence: 31 - i })),
      compras: Array.from({ length: 48 }, (_, i) => ({ id: "c" + i, cartao: "k" + (i % 31), desc: i ? "Compra " + i : "", valorParcela: r2(10.05 + i * 1.11), parcelas: i + 1, inicio: i % 2 ? cur : antes, dono: i % 5 ? "" : "Irmã", criado: 1790000000000 + i }))
        .concat([{ id: "s1", cartao: "k0", desc: "Assinatura encerrada", valorParcela: 19.9, parcelas: 0, inicio: antes, dono: "", fim: cur },
          { id: "dv", cartao: "k1", desc: "Dividida", valorParcela: 3.33, parcelas: 3, inicio: cur, dono: "", partes: [{ p: "", v: 1.67 }, { p: "Irmã", v: 1.66 }] }]),
      fixos: Array.from({ length: 31 }, (_, i) => ({ id: "f" + i, desc: "Fixo " + (i + 1), valor: r2(1.01 * (i + 1)), caixinha: i === 3 ? "apagada" : "a", forma: i === 4 ? "Cheque" : "Pix", dia: i + 1, desde: cur, pulados: [cur] })),
      metas: [{ id: "m1", nome: "Reserva", onde: "", alvo: 1000.01, atual: 0, aporte: 0, taxa: 0 }, { id: "m2", nome: "Batida", onde: "Banco", alvo: 10, atual: 12.34, aporte: 5.5, taxa: 13.75 }],
      recebidos: { [cur]: { "Irmã": true } },
      pessoas: [{ nome: "Irmã", cor: "#abc" }, { nome: "Sem cor" }],
      dividas: [{ id: "d1", pessoa: "Irmã", desc: "", valor: 0.01, data: cur + "-01", recebido: false }, { id: "d2", pessoa: "Fora da lista", desc: "Pix", valor: 1234.56, data: cur + "-" + pad(ult), recebido: true }],
      taxaRef: 10.65,
      meses: {
        [cur]: { gastos: [
          { id: "g1", valor: 0.01, descricao: "", caixinha: "apagada", forma: "Cheque", data: cur + "-01", criado: 1790000000000 },
          { id: "g2", valor: 1234.56, descricao: "Último dia", caixinha: "b", forma: "Pix", data: cur + "-" + pad(ult), criado: 1790000000001, ex: true },
        ], entradas: [{ id: "e1", valor: 5400.5, descricao: "Salário", data: cur + "-05", criado: 1790000000002 }], limites: { a: 900.5, b: 0 }, saldoInicial: 1234.56 },
        [antes]: { gastos: [{ id: "g3", valor: 99.99, descricao: "Fevereiro", caixinha: "a", forma: "Débito", data: antes + "-28", criado: 1790000000003, fixoId: "f0" }] },
      },
    }]);
    for (const [nome, estado] of casos) {
      await importarBackup(p, estado);
      conferirIntacto(estado, await guardado(p), nome);
    }
  },
  "Backup adulterado com marcação HTML não roda nada em nenhuma tela": async (p) => {
    // cada campo que vai para a tela recebe uma marcação que, se entrar crua no HTML, grava window.__xss
    const X = '"><img src=x onerror="window.__xss=(window.__xss||0)+1">', pad = (n) => String(n).padStart(2, "0");
    const hoje = new Date(), cur = hoje.getFullYear() + "-" + pad(hoje.getMonth() + 1);
    await comExemplo(p);
    // primeiro, a contagem da confirmação: um "gastos" ou "metas" que não é lista não pode levar marcação ao aviso
    await p.aba("ajustes/dados");
    await p.avaliar((txt) => { const i = document.querySelector("#impFile"), dt = new DataTransfer(); dt.items.add(new File([txt], "b.json")); i.files = dt.files; i.dispatchEvent(new Event("change", { bubbles: true })); },
      JSON.stringify({ caixinhas: [{ id: "a", nome: "A", cor: "#9C9BF5" }], compras: { length: X }, metas: { length: X }, meses: { [cur]: { gastos: { length: X } } } }));
    await p.espera(600);
    igual(await p.avaliar(() => window.__xss), undefined, "a confirmação da importação rodou a marcação do backup");
    await p.clicar('[data-act="imp-no"]');
    const mal = {
      onboarded: true, guiaVisto: true, taxaRef: X,
      caixinhas: [{ id: "a", nome: X, cor: X, ajuda: X, icone: X }, { id: X, nome: "Outra", cor: "red;background:url(x)" }, X, null, 5],
      limitesPadrao: { a: X },
      formas: [X, "Pix", { x: X }],
      cartoes: [{ id: "k1", nome: X, fecha: X, vence: X }, X],
      compras: [{ id: "c1", cartao: "k1", desc: X, valorParcela: X, parcelas: X, inicio: cur, dono: X }, { id: "c3", cartao: "k1", desc: "Dividida", valorParcela: 20, parcelas: 1, inicio: cur, dono: "", partes: [{ p: X, v: X }, X, { p: "", v: 10 }] }, { id: "c2", cartao: "k1", desc: "Assinatura", valorParcela: 10, parcelas: 0, inicio: X, dono: "", fim: X }],
      fixos: [{ id: "f1", desc: X, valor: X, caixinha: "a", forma: X, dia: X, desde: cur, pulados: [] }, X],
      metas: [{ id: "m1", nome: X, onde: X, alvo: X, atual: X, aporte: X, taxa: X }, X],
      recebidos: { [cur]: { [X]: true } },
      pessoas: [{ nome: X, cor: X }, X, null, { nome: 5 }],
      dividas: [{ id: X, pessoa: X, desc: X, valor: X, data: X, recebido: X }, X],
      tabelas: { ano: X, inss: { faixas: X }, irrf: { faixas: [[X, X, X]] }, fgts: X },
      meses: {
        [cur]: { gastos: [{ id: "g1", valor: X, descricao: X, caixinha: "a", forma: X, data: X }, { id: X, valor: 5, descricao: "ok", caixinha: X, forma: "Pix", data: cur + "-02" }, X, null],
          entradas: [{ id: "e1", valor: X, descricao: X, data: X }], limites: { a: X }, saldoInicial: X },
        [X]: { gastos: [{ id: "g9", valor: 1, descricao: X, caixinha: "a", forma: "Pix", data: X }] },
      },
    };
    await importarBackup(p, mal);
    const conferir = async (onde) => {
      await p.espera(400); // a imagem quebrada avisa (onerror) depois de tentar carregar
      igual(await p.avaliar(() => window.__xss), undefined, "a marcação do backup rodou em " + onde);
      igual(await p.avaliar(() => document.querySelectorAll("img").length), 0, "apareceu uma imagem que veio do backup em " + onde);
    };
    for (const t of ["inicio", "mes", "graficos", "cartao", "metas", "calc", "ajustes", "ajustes/caixinhas", "ajustes/pagamento", "ajustes/dados", "guia"]) { await p.aba(t); await conferir(t); }
    // a lista do Mês com todos os meses, a folha de lançar e a edição de um gasto
    await p.aba("mes"); await abrirLancT(p); await p.avaliar(() => { const c = document.querySelector("#fTodos"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); }); await conferir("Mês com todos os meses");
    await p.clicar("#fab"); await conferir("folha de lançar");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    await p.clicar("#mesLista .n-lanc"); await conferir("edição de um gasto");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    // 2.1: edição de pessoa, divisão de compra e edição da compra dividida, com o nome adulterado
    await p.aba("cartao");
    await p.avaliar(() => document.querySelector('[data-act="p-edit"]').click()); await conferir("edição de pessoa");
    await p.avaliar(() => document.querySelector('[data-act="p-cancel"]').click());
    await p.avaliar(() => document.querySelector('[data-act="compra-nova"]').click());
    await p.avaliar(() => { const e = document.querySelector("#gDono"); e.value = "__div"; e.dispatchEvent(new Event("change", { bubbles: true })); }); await conferir("divisão de compra");
    await fecharFolhaT(p);
    await verCompraT(p, "c3"); await conferir("folha da compra"); await p.clicar('#folhaCompra [data-act="compra-edit"]'); await conferir("edição de compra dividida");
    await fecharFolhaT(p);
    // e depois de abrir de novo (a limpeza vale também para o que já está guardado)
    await p.recarregar();
    for (const t of ["inicio", "mes", "cartao", "metas"]) { await p.aba(t); await conferir(t + " depois de reabrir"); }
  },
  "Backup estragado não derruba o app; se o desenho falhar, a importação volta atrás e avisa": async (p) => {
    const pad = (n) => String(n).padStart(2, "0"), h = new Date(), cur = h.getFullYear() + "-" + pad(h.getMonth() + 1);
    await comExemplo(p);
    // 1) itens malformados: gasto sem data, caixinha que não é objeto, entrada vazia, compra sem início, cartão sem dias
    await importarBackup(p, { onboarded: true, guiaVisto: true, caixinhas: [5, { id: "a", nome: "Casa", cor: "#9C9BF5" }], limitesPadrao: { a: 500 },
      cartoes: [{ id: "k", nome: "Cartão" }], compras: [{ id: "c", cartao: "k", desc: "Fone", valorParcela: 50, parcelas: 2 }],
      meses: { [cur]: { gastos: [{ id: "g1", valor: 10, descricao: "Sem data", caixinha: "a", forma: "Pix" }], entradas: [null] } } });
    for (const t of ["inicio", "mes", "graficos", "cartao"]) await p.aba(t);
    await p.aba("mes"); await abrirLancT(p);
    certo((await p.texto("#mesLista")).includes("Sem data"), "o gasto sem data devia continuar lá (com uma data segura): " + await p.texto("#mesLista"));
    await p.recarregar();
    igual(await p.texto("#inSobra"), "R$ 490,00", "o app abre depois do backup estragado");
    // 2) se mesmo assim o desenho falhar no meio, nada é trocado: os dados de antes ficam e a pessoa é avisada
    const antes = await guardado(p);
    await p.aba("ajustes/dados");
    await p.avaliar((txt) => { const i = document.querySelector("#impFile"), dt = new DataTransfer(); dt.items.add(new File([txt], "b.json")); i.files = dt.files; i.dispatchEvent(new Event("change", { bubbles: true })); },
      JSON.stringify({ caixinhas: [{ id: "z", nome: "Zebra", cor: "#9C9BF5" }], limitesPadrao: { z: 1 } }));
    certo(await p.ate(() => !!document.querySelector('#impConfirm [data-act="imp-ok"]')), "a importação devia pedir confirmação");
    // um desenho que falha uma vez (simula um defeito que a limpeza não previu)
    await p.avaliar(() => { const o = Date.prototype.toLocaleDateString; window.__quebrar = true; Date.prototype.toLocaleDateString = function (...a) { if (window.__quebrar) { window.__quebrar = false; throw new Error("desenho quebrado"); } return o.apply(this, a); }; });
    await p.clicar('[data-act="imp-ok"]'); await p.espera(300);
    igual(await p.avaliar(() => window.__quebrar), false, "o desenho devia ter falhado uma vez");
    certo((await p.texto("#impConfirm")).includes("Nada foi trocado"), "devia avisar que nada foi trocado: " + await p.texto("#impConfirm"));
    igual(canon(await guardado(p)), canon(antes), "os dados guardados continuam os de antes");
    await p.aba("inicio");
    certo(!(await p.texto("#inCx")).includes("Zebra"), "a tela continua com os dados de antes: " + await p.texto("#inCx"));
    await p.recarregar();
    igual(await p.texto("#inSobra"), "R$ 490,00", "e o app abre com eles");
  },
  "Início e telas vizinhas sem estourar, nos temas noite e dia (prints)": async (p) => {
    await comExemplo(p);
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })), tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) {
        await p.tamanho(w, h); await p.recarregar();
        for (const t of ["inicio", "mes", "graficos", "cartao", "metas", "calc", "ajustes", "ajustes/aparencia", "ajustes/caixinhas", "ajustes/pin", "ajustes/dados", "guia", "apoie"]) {
          await p.aba(t);
          const sobra = await p.avaliar(() => document.documentElement.scrollWidth - innerWidth);
          certo(sobra <= 0, `a aba ${t} passa ${sobra}px da largura em ${w}px no tema ${tema}`);
          const nome = t.replace("/", "-");
          await p.print(`20-${nome}-${tema}-${w}`);
          if (["inicio", "mes", "cartao", "metas"].includes(t)) await p.print(`20-${nome}-${tema}-${w}-inteira`, true);
        }
        await p.aba("inicio"); await p.clicar("#fab"); await p.espera(150);
        await p.print(`20-folha-${tema}-${w}`);
        await p.clicar('.folha-topo [data-act="folha-fechar"]');
        // edição de um gasto (com Apagar), aviso, passo a passo da primeira abertura e trava do PIN
        await p.aba("mes"); await abrirLancT(p); await p.clicar("#mesLista .n-lanc"); await p.espera(150);
        await p.print(`20-folha-editar-${tema}-${w}`);
        await p.clicar('.folha-topo [data-act="folha-fechar"]');
        await p.avaliar(() => { const t = document.querySelector("#toast"); t.textContent = "Lançado. Lazer: sobra R$ 358,70"; t.hidden = false; });
        await p.print(`20-aviso-${tema}-${w}`);
        await p.clicar('#v-guia [data-act="onb-replay"]');
        await p.print(`20-passo-a-passo-${tema}-${w}`);
        await p.clicar('[data-act="onb-next"]'); await p.print(`20-passo-a-passo-2-${tema}-${w}`);
        await p.clicar('[data-act="onb-prev"]'); await p.clicar('[data-act="onb-skip"]');
        await p.avaliar(() => document.documentElement.setAttribute("data-trava", ""));
        await p.print(`20-pin-${tema}-${w}`);
        await p.avaliar(() => document.documentElement.removeAttribute("data-trava"));
      }
    }
  },
  "Lançar pelo botão fixo, sem sair do Início": async (p) => {
    await comExemplo(p);
    await p.clicar("#fab");
    certo(await p.visivel("#folhaGasto"), "a folha não abriu");
    await p.digitar("#gValor", "50");
    igual(await p.texto("#gPrev"), "Cabe. Lazer fica com R$ 358,70.", "aviso de cabe");
    await p.print("03-folha-lancar");
    await p.digitar("#gDesc", "Cinema");
    await p.clicar("#gBtn");
    await p.espera(200);
    certo(!(await p.visivel("#folhaGasto")), "a folha devia fechar depois de lançar");
    igual(await p.abaAtual(), "inicio", "aba depois de lançar");
    igual(await p.texto("#inSobra"), "R$ 1.069,30", "sobra depois do gasto");
    certo(await p.visivel("#fab"), "botão Lançar devia voltar");
  },
  "Não cabe: avisa em quanto estoura": async (p) => {
    await comExemplo(p);
    await p.clicar("#fab");
    await p.digitar("#gValor", "600");
    igual(await p.texto("#gPrev"), "Não cabe: Lazer estoura em R$ 191,30. Dá para remanejar de outra caixinha.", "aviso de não cabe");
  },
  "Editar abre a mesma folha e Esc cancela": async (p) => {
    await comExemplo(p);
    await p.aba("mes"); await abrirLancT(p);
    await p.clicar('#mesLista .n-lanc[data-act="ed-gasto"]'); // a linha inteira é o botão de editar
    certo(await p.visivel("#folhaGasto"), "a folha não abriu para editar");
    igual(await p.texto("#gHead"), "Editar gasto", "título da folha");
    await p.avaliar(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    await p.espera(150);
    certo(!(await p.visivel("#folhaGasto")), "Esc devia fechar");
    igual(await p.texto("#gHead"), "Lançar gasto", "a edição devia ser cancelada");
    igual(await p.abaAtual(), "mes", "aba depois de cancelar");
    await p.print("04-mes", true);
  },
  "Voltar do aparelho fecha só a folha": async (p) => {
    await comExemplo(p);
    await p.aba("cartao");
    await p.clicar("#fab");
    await p.avaliar(() => history.back());
    await p.espera(250);
    certo(!(await p.visivel("#folhaGasto")), "voltar devia fechar a folha");
    igual(await p.abaAtual(), "cartao", "voltar não devia trocar de aba");
    await p.clicar("#fab");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    await p.espera(250);
    igual(await p.abaAtual(), "cartao", "fechar no × não devia trocar de aba");
  },
  "Barra com 4 abas e o +, e Calculadoras pelo Início": async (p) => {
    await comExemplo(p);
    igual(await p.avaliar(() => document.querySelectorAll(".tabs nav > *").length), 5, "4 abas e o + na barra");
    await p.clicar('#inLinks [data-go="calc"]');
    igual(await p.abaAtual(), "calc", "atalho das calculadoras");
    igual(await p.avaliar(() => document.querySelector('.tabs a[aria-current="page"]').dataset.tab), "inicio", "aba acesa nas calculadoras");
    await p.clicar('#v-calc [data-go="inicio"]');
    igual(await p.abaAtual(), "inicio", "voltar ao Início");
  },
  "Ícone escolhido em Ajustes fica salvo": async (p) => {
    await comExemplo(p);
    await p.aba("ajustes");
    await p.clicar('[data-act="cx-ico"][data-i="0"][data-ico="pet"]');
    await p.print("05-ajustes-caixinhas");
    await p.clicar('[data-act="cx-save"]');
    igual(await p.avaliar(() => JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).caixinhas[0].icone), "pet", "ícone salvo");
  },
  "Cópia automática neste aparelho desfaz um apagar tudo": async (p) => {
    await p.clicar('[data-act="onb-skip"]');
    await p.clicar("#fab"); await p.digitar("#gValor", "50"); await p.digitar("#gDesc", "Cinema"); await p.clicar("#gBtn");
    await p.espera(1900);
    await p.aba("ajustes");
    igual(await p.texto("#bkpCopias summary"), "Cópias neste aparelho (1)", "cópia do dia");
    await p.clicar('[data-act="wipe"]'); await p.clicar('[data-act="wipe"]');
    await p.espera(400);
    igual(await p.avaliar(() => Object.keys(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses).length), 0, "dados depois de apagar tudo");
    igual(await p.texto("#bkpCopias summary"), "Cópias neste aparelho (2)", "cópia de antes de apagar");
    certo((await p.texto("#bkpCopias .copia span")).startsWith("Antes de apagar tudo"), "a cópia mais recente devia ser a de antes de apagar");
    await p.avaliar(() => { document.querySelector("#bkpCopias").open = true; document.querySelector("#bkpBox").scrollIntoView(); });
    await p.espera(3600); // deixa o aviso sumir da frente
    await p.print("06-backup");
    await p.clicar('[data-act="bkp-rest"]');
    await p.clicar('[data-act="imp-ok"]');
    igual(await p.avaliar(() => Object.values(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses)[0].gastos[0].descricao), "Cinema", "gasto de volta depois de restaurar");
  },
  "Backup automático grava um arquivo por dia na pasta escolhida": async (p) => {
    await escolherPastaPC(p, []);
    const arq = await arqHoje(p), ler = () => lerPC(p, [SUBPASTA], arq); // pasta vazia: o app grava na subpasta que criou
    certo((await ler() || "").includes("Cinema"), "o arquivo do dia não foi gravado na pasta");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta"), "o estado da pasta não apareceu");
    await p.clicar("#fab"); await p.digitar("#gValor", "20"); await p.digitar("#gDesc", "Pipoca"); await p.clicar("#gBtn");
    await p.espera(1900);
    certo((await ler() || "").includes("Pipoca"), "o arquivo não foi atualizado depois de um novo gasto");
    // arquivos antigos: sobram só os 7 mais recentes
    for (let i = 1; i <= 9; i++) await criarPC(p, [SUBPASTA], "caixinhas-backup-2020-01-0" + i + ".json", "{}");
    await p.clicar("#fab"); await p.digitar("#gValor", "5"); await p.digitar("#gDesc", "Bala"); await p.clicar("#gBtn");
    await p.espera(1900);
    igual((await pastaPC(p, [SUBPASTA])).filter((n) => n.startsWith("caixinhas-backup-")).length, 7, "arquivos de backup na pasta");
  },
  "Pasta do backup no PC: na pasta vazia o app cria “Orolon Caixinhas”, grava dentro e recria se for apagada": async (p) => {
    await p.aba("ajustes/dados");
    certo((await p.texto("#bkpBox")).includes("cria uma pasta “Orolon Caixinhas”"), "a ajuda de escolher a pasta conta da subpasta: " + await p.texto("#bkpBox"));
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => { localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })); window.TemaCx.aplicar(window.TemaCx.porId(tema)); }, tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) { await p.tamanho(w, h); await p.espera(150); await p.avaliar(() => document.querySelector("#bkpBox").scrollIntoView()); await p.print(`31-backup-escolher-${tema}-${w}`); }
    }
    await p.tamanho(360, 780);
    await escolherPastaPC(p, []);
    const arq = await arqHoje(p);
    igual(JSON.stringify(await pastaPC(p)), JSON.stringify([SUBPASTA + "/"]), "na pasta escolhida fica só a subpasta, nada solto");
    certo((await lerPC(p, [SUBPASTA], arq) || "").includes("Cinema"), "o arquivo do dia vai para dentro da subpasta");
    const gravando = "Gravando na pasta “escolhida/Orolon Caixinhas”"; // a pasta particular do navegador não tem nome: o app mostra "escolhida"
    certo((await p.texto("#bkpBox")).includes(gravando), "o nome mostrado indica a subpasta: " + await p.texto("#bkpBox"));
    await p.avaliar(() => document.querySelector("#bkpBox").scrollIntoView()); await p.espera(3600);
    for (const tema of ["dia", "noite"]) {
      await p.avaliar((tema) => { localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })); window.TemaCx.aplicar(window.TemaCx.porId(tema)); }, tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) { await p.tamanho(w, h); await p.espera(150); await p.avaliar(() => document.querySelector("#bkpBox").scrollIntoView()); await p.print(`31-backup-gravando-${tema}-${w}`); }
    }
    await p.tamanho(360, 780);
    await p.recarregar(); await p.aba("ajustes/dados");
    certo((await p.texto("#bkpBox")).includes(gravando), "a subpasta continua depois de reabrir: " + await p.texto("#bkpBox"));
    // a pessoa apagou a subpasta: a próxima gravação cria de novo
    await p.avaliar(async (n) => (await navigator.storage.getDirectory()).removeEntry(n, { recursive: true }), SUBPASTA);
    await lancar(p, 20, "Pipoca"); await p.espera(1900);
    certo((await lerPC(p, [SUBPASTA], arq) || "").includes("Pipoca"), "a subpasta apagada volta na gravação seguinte");
    igual(JSON.stringify(await pastaPC(p)), JSON.stringify([SUBPASTA + "/"]), "nada solto na pasta escolhida depois de recriar");
  },
  "Pasta do backup no PC: a pasta que já se chama “Orolon Caixinhas” não ganha outra dentro": async (p) => {
    await escolherPastaPC(p, [SUBPASTA]);
    igual(JSON.stringify(await pastaPC(p, [SUBPASTA])), JSON.stringify([await arqHoje(p)]), "grava direto na pasta, sem aninhar");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “Orolon Caixinhas”"), "nome mostrado sem repetir: " + await p.texto("#bkpBox"));
  },
  "Pasta do backup no PC: pasta com cópias soltas continua sendo usada como antes": async (p) => {
    await criarPC(p, [], "caixinhas-backup-2020-01-01.json", "{}");
    await escolherPastaPC(p, []);
    igual(JSON.stringify(await pastaPC(p)), JSON.stringify(["caixinhas-backup-2020-01-01.json", await arqHoje(p)].sort()), "grava ao lado das cópias, sem criar subpasta");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “escolhida”"), "nome mostrado sem subpasta: " + await p.texto("#bkpBox"));
  },
  "Pasta do backup no PC: a subpasta que já existe é usada e a cópia do celular fica": async (p) => {
    const outro = "caixinhas-backup-2026-01-01-zzzz.json";
    await criarPC(p, [SUBPASTA], outro, "{}");
    await escolherPastaPC(p, []);
    igual(JSON.stringify(await pastaPC(p)), JSON.stringify([SUBPASTA + "/"]), "nada solto na pasta escolhida");
    igual(JSON.stringify(await pastaPC(p, [SUBPASTA])), JSON.stringify([await arqHoje(p), outro].sort()), "grava na subpasta que já existia e não apaga a cópia do outro aparelho");
  },
  "Pasta do backup no PC: se não der para criar a subpasta, grava na pasta escolhida sem erro": async (p) => {
    await criarPC(p, [], SUBPASTA, "não é pasta"); // um arquivo com o nome da subpasta: criar a pasta falha
    await escolherPastaPC(p, []);
    certo((await lerPC(p, [], await arqHoje(p)) || "").includes("Cinema"), "o arquivo do dia vai para a pasta escolhida");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “escolhida”"), "nome mostrado sem subpasta: " + await p.texto("#bkpBox"));
  },
  "Pasta do backup no PC: Salvar agora na pasta grava a cópia de hoje na hora": async (p) => {
    await escolherPastaPC(p, []);
    const nome = await arqHoje(p);
    await criarPC(p, [SUBPASTA], nome, "velho"); // a cópia do dia já saiu antes; sem lançamento novo o app não grava sozinho
    await p.clicar('[data-act="bkp-agora"]'); await p.espera(500);
    certo((await lerPC(p, [SUBPASTA], nome) || "").includes("Cinema"), "o botão gravou a cópia de agora na pasta");
    certo((await p.texto("#toast")).includes("Backup salvo na pasta"), "avisa que salvou: " + await p.texto("#toast"));
  },
  "Pasta do backup no PC: a pasta escolhida antes desta versão continua recebendo os arquivos": async (p) => {
    await p.clicar('[data-act="onb-skip"]'); await lancar(p, 50, "Cinema");
    // como a 1.9 e a 2.0 de antes guardavam: só a pasta, sem o campo da subpasta
    await p.avaliar(async () => { const h = await navigator.storage.getDirectory(); await new Promise((ok, erro) => { const rq = indexedDB.open("caixinhas-orologia-copias", 1); rq.onerror = erro; rq.onsuccess = () => { const tx = rq.result.transaction("cfg", "readwrite"); tx.objectStore("cfg").put(h, "pasta"); tx.oncomplete = () => { rq.result.close(); ok(); }; tx.onerror = erro; }; }); });
    await p.recarregar(); await p.espera(1900);
    certo((await lerPC(p, [], await arqHoje(p)) || "").includes("Cinema"), "grava onde gravava");
    igual(await pastaPC(p, [SUBPASTA]), null, "sem subpasta para quem já tinha pasta");
    await p.aba("ajustes/dados");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “escolhida”"), "nome mostrado sem subpasta: " + await p.texto("#bkpBox"));
  },
  "Pasta do backup no PC: ao trocar de pasta, nada é gravado enquanto o app decide a subpasta": async (p) => {
    await escolherPastaPC(p, ["A"]);
    // a pasta nova demora a responder (pasta de rede, por exemplo): a decisão da subpasta fica em curso por alguns segundos
    await p.avaliar(() => { window.showDirectoryPicker = async () => {
      const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("B", { create: true });
      return new Proxy(d, { get(t, k) {
        if (k === "keys") return () => (async function* () { await new Promise((ok) => setTimeout(ok, 3500)); yield* t.keys(); })();
        const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v;
      } });
    }; });
    await p.clicar('[data-act="bkp-pasta"]');
    await lancar(p, 20, "Pipoca"); await p.espera(2000); // o backup agendado (1,2 s) cai no meio da decisão
    igual(JSON.stringify(await pastaPC(p, ["B"])), "[]", "nada gravado na pasta nova antes da decisão");
    await p.espera(2500);
    igual(JSON.stringify(await pastaPC(p, ["B"])), JSON.stringify([SUBPASTA + "/"]), "depois da decisão, só a subpasta na pasta nova");
  },
  "Pasta do backup no PC: o conselho sugere criar a pasta “Orolon Caixinhas” em Documentos": async (p) => {
    await p.aba("ajustes/dados");
    const t = await p.texto("#bkpDica");
    certo(t.includes("Crie a pasta “Orolon Caixinhas” dentro de Documentos") && !t.includes("Backup Caixinhas"), "exemplo do conselho: " + t);
  },
  "Abertura longa toca toda vez que o app abre; ao voltar para o Início, a curta": { movimento: true, fn: async (p) => {
    await comExemplo(p);
    await p.espera(2200);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "longa", "primeira abertura do dia");
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra ao fim da abertura longa");
    await p.recarregar(); await p.espera(300);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "longa", "abrir o app de novo no mesmo dia");
    await p.espera(2200); await p.aba("mes"); await p.aba("inicio"); await p.espera(700);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "curta", "voltar para o Início sem fechar o app");
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra ao fim da abertura curta");
  } },
  "Durante a abertura a sobra conta até o valor": { movimento: true, fn: async (p) => {
    await comExemplo(p);
    await p.avaliar(() => { location.reload(); }).catch(() => {});
    let contou = false;
    for (let i = 0; i < 24 && !contou; i++) { await p.espera(50); const v = await p.texto("#inSobra").catch(() => null); if (v && v !== "R$ 1.119,30") contou = true; }
    certo(contou, "a sobra apareceu pronta, sem contar");
    await p.espera(2200);
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra ao fim da contagem");
    igual(await p.avaliar(() => document.querySelectorAll("#inCx .n-bloco[data-cx]").length), 3, "caixinhas no Início");
  } },
  "Início se refaz quando as caixinhas mudam": async (p) => {
    await comExemplo(p);
    await p.aba("ajustes");
    await p.clicar('[data-act="cx-add"]'); await p.clicar('[data-act="cx-save"]');
    await p.aba("inicio");
    igual(await p.avaliar(() => document.querySelectorAll("#inCx .n-bloco[data-cx]").length), 4, "caixinhas no Início depois de criar uma");
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra não muda com caixinha sem limite");
  },
  "Com PIN, a abertura espera o desbloqueio": { movimento: true, fn: async (p) => {
    await comExemplo(p);
    await p.aba("ajustes");
    await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]');
    await p.aba("inicio"); // o endereço guarda a aba; a abertura só toca com o Início à vista
    await p.avaliar(() => { location.reload(); }).catch(() => {});
    await p.espera(1500);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura || ""), "", "a abertura não devia tocar atrás do bloqueio");
    for (const n of "1234") await p.clicar('[data-tk="' + n + '"]');
    await p.espera(300);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "longa", "abertura depois de desbloquear");
    await p.espera(2200);
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra depois de desbloquear");
  } },
  "Início no tema claro": async (p) => {
    await comExemplo(p);
    await p.aba("ajustes");
    await p.avaliar(() => document.querySelectorAll('[data-tm="usar"]')[1].click());
    await p.aba("inicio"); await p.espera(3600);
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra no tema claro");
    await p.print("07-inicio-claro");
  },
  "Arco aguenta caixinha sem limite": async (p) => {
    const semear = (comGasto) => p.avaliar((comGasto) => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, caixinhas: [{ id: "a", nome: "Avulsos", cor: "#9C9BF5" }, { id: "b", nome: "Outra", cor: "#E3C98A" }], limitesPadrao: { a: 0, b: 0 },
        meses: comGasto ? { [mes]: { gastos: [{ id: "g1", valor: 30, descricao: "Pão", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } : {} }));
    }, comGasto);
    for (const comGasto of [true, false]) {
      await semear(comGasto); await p.recarregar();
      const ruim = await p.avaliar(() => [...document.querySelectorAll("#inResumo #arco, #inResumo #arco *")].flatMap((e) => [...e.attributes].map((a) => a.value)).filter((v) => /NaN|undefined|Infinity/.test(v)));
      igual(ruim.length, 0, "atributos quebrados no arco (" + (comGasto ? "com" : "sem") + " gasto): " + ruim.join(" | "));
      igual(await p.texto("#inSobra"), comGasto ? "-R$ 30,00" : "R$ 0,00", "sobra sem limite");
      // a ponta esquerda do arco segue o primeiro pedaço: sem limite, o gasto todo já passou dele (cor de alerta)
      const ini = await p.avaliar(() => { const c = document.querySelector('#arco [data-d="ini"]'); return c.getAttribute("opacity") === "1" ? c.getAttribute("fill") : "escondida"; });
      igual(ini, comGasto ? "var(--over)" : "escondida", "cor da ponta esquerda do arco (" + (comGasto ? "com" : "sem") + " gasto)");
      // sobra negativa: não diz "R$ 0,00 por dia"
      const dia = await p.avaliar(() => document.querySelector("#inResumo .dia").innerText.replace(/\s+/g, " ").trim()); // o que aparece (e o leitor de tela ouve)
      if (comGasto) certo(dia === "passou do limite" && !/por dia/.test(dia), "com a sobra negativa o centro do arco devia dizer só que passou do limite: " + dia);
      else igual(dia, "sem limite definido", "sem limite e sem gasto o centro do arco não diz \"R$ 0,00 por dia\" (2.3)");
    }
  },
  "Estourou: mostra quanto passou": async (p) => {
    await comExemplo(p);
    await lancar(p, 600, "Viagem de fim de semana");
    certo((await p.texto('#inCx .n-bloco[data-cx="lazer"]')).includes("passou R$ 191,30"), "a caixinha estourada devia dizer quanto passou: " + await p.texto('#inCx .n-bloco[data-cx="lazer"]'));
    igual(await p.texto('#inCx .n-bloco[data-cx="diaadia"] small'), "", "caixinha dentro do limite não tem aviso");
    certo(await p.avaliar(() => { const e = document.querySelector('#arco .arco-exc[data-cx="lazer"]'); return !!e && e.getTotalLength() > 1; }), "o trecho que passou do limite devia aparecer no arco");
  },
  "Lançar no Início faz o arco reagir": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.espera(2300);
    await lancar(p, 50, "Cinema");
    certo((await animando(p)) > 0, "nada se moveu depois de lançar");
    igual(await p.texto("#inResumo .ficha"), "− R$ 50,00", "valor lançado no centro do arco");
    await p.espera(1500);
    igual(await animando(p), 0, "animações que não terminaram");
    igual(await p.texto("#inSobra"), "R$ 1.069,30", "sobra depois de lançar");
  } },
  "Lançar no Mês faz a barra da caixinha reagir": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.aba("mes");
    await lancar(p, 50, "Cinema");
    certo((await p.avaliar(() => document.querySelector('#mesBoxes .box[data-cx="lazer"] .bar i').getAnimations().length)) > 0, "a barra do Lazer não se moveu");
    await p.espera(1200);
    igual(await animando(p), 0, "animações que não terminaram");
  } },
  "Lançar no meio da abertura termina no valor certo": { movimento: true, fn: async (p) => {
    await comExemplo(p);
    await p.avaliar(() => { location.reload(); }).catch(() => {});
    await p.espera(350);
    await lancar(p, 50, "Cinema");
    await p.espera(2500);
    igual(await p.texto("#inSobra"), "R$ 1.069,30", "sobra depois de lançar durante a abertura");
    igual(await p.texto('#inCx .n-bloco[data-cx="lazer"] .v'), "R$ 358,70", "sobra do Lazer");
  } },
  "Abertura curta: só o arco e os anéis andam, os números já vêm certos": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.espera(2300); // a longa já tocou
    await p.aba("mes"); await p.avaliar(() => { location.hash = "#inicio"; }); // voltar para o Início toca a curta
    const vistos = [];
    for (let i = 0; i < 12; i++) { await p.espera(30); const v = await p.avaliar(() => { const b = document.querySelector("#inSobra"), l = document.querySelector('#inCx .n-bloco[data-cx="lazer"] .v'); return b && l && b.textContent ? (b.textContent + " | " + l.textContent).replace(/\s/g, " ") : null; }).catch(() => null); if (v) vistos.push(v); }
    certo(vistos.length >= 3, "poucas amostras: " + vistos.length);
    const errados = vistos.filter((v) => v !== "R$ 1.119,30 | R$ 408,70");
    igual(errados.length, 0, "números que contaram na abertura curta: " + errados.slice(0, 3).join(" ; "));
  } },
  "Sobra grande não muda de tamanho durante a contagem": { movimento: true, fn: async (p) => {
    await p.avaliar(() => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 100000 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 99995, descricao: "Carro", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } }));
      location.reload();
    }).catch(() => {});
    const classes = new Set();
    for (let i = 0; i < 40; i++) { await p.espera(40); const c = await p.avaliar(() => { const b = document.querySelector("#inSobra"); return b && b.textContent ? String(b.classList.contains("longo")) : null; }).catch(() => null); if (c) classes.add(c); }
    igual(classes.size, 1, "o tamanho do número mudou durante a contagem: " + [...classes].join(","));
    igual(await p.texto("#inSobra"), "R$ 5,00", "sobra no fim");
  } },
  "Aviso 'passou R$' aparece inteiro mesmo com nome comprido": async (p) => {
    await p.avaliar(() => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, caixinhas: [{ id: "a", nome: "Mercado e padaria do bairro", cor: "#9C9BF5" }], limitesPadrao: { a: 100 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 250, descricao: "Compras", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } }));
    });
    await p.tamanho(320, 640); await p.recarregar(); await p.espera(1500);
    const m = await p.avaliar(() => { const b = document.querySelector("#inCx .n-bloco[data-cx]"), s = b.querySelector("small"), r = s.getBoundingClientRect(), rb = b.getBoundingClientRect(); return { texto: s.textContent, dentro: r.right <= rb.right + 1 && r.left >= rb.left - 1 && r.bottom <= rb.bottom + 1 && r.width > 0, nomeCortado: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1 }; });
    igual(m.texto.replace(/\s/g, " "), "passou R$ 150,00", "texto do aviso");
    certo(m.dentro, "o aviso 'passou' ficou fora da área visível do bloco");
    igual(m.nomeCortado, false, "o bloco inteiro estourou a largura");
  },
  "Gastar além do limite durante a abertura não corta o marcador de hoje": { movimento: true, fn: async (p) => {
    await comExemplo(p);
    await p.avaliar(() => { location.reload(); }).catch(() => {});
    await p.espera(120);
    await p.avaliar(() => {
      // ângulo do marcador de hoje no arco (anda de 0 até a posição do dia durante a abertura longa)
      window.__fio = () => parseFloat((/rotate\(([-\d.]+)/.exec(document.querySelector("#arcoHoje").getAttribute("transform") || "") || [0, 0])[1]);
      const arcoVisto = () => { const a = document.querySelector("#arco"), an = a.getAnimations()[0]; return { el: a, op: Number(getComputedStyle(a).opacity), prog: an ? an.effect.getComputedTiming().progress : null }; };
      document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("#gBtn")) {
        const a0 = arcoVisto(); window.__antes = window.__fio(); window.__opAntes = a0.op; window.__prog0 = a0.prog;
        setTimeout(() => { const a1 = arcoVisto(); window.__depois = window.__fio(); window.__refez = a1.el !== a0.el; window.__opDepois = a1.op; window.__prog = a1.prog; }, 40);
      } }, true);
    });
    // Objetivos ainda não tem gasto no exemplo: o primeiro gasto nela cria um pedaço novo e obriga a refazer o arco no meio da abertura
    // tudo de uma vez, para o lançamento chegar enquanto a entrada do arco (700 ms) ainda corre, mas já longe do começo
    // (no começo o marcador anda rápido demais para medir o salto em 40 ms)
    await p.espera(300);
    await p.avaliar(() => {
      document.querySelector("#fab").click(); document.querySelector('label[for="' + document.querySelector('input[name="gCx"][value="objetivos"]').id + '"]').click();
      for (const [q, v] of [["#gValor", "400"], ["#gDesc", "Viagem"]]) { const e = document.querySelector(q); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); }
      document.querySelector("#gBtn").click();
    });
    await p.espera(2500);
    const f = await p.avaliar(() => ({ antes: window.__antes, depois: window.__depois, fim: window.__fio(), refez: window.__refez, opAntes: window.__opAntes, opDepois: window.__opDepois, prog0: window.__prog0, prog: window.__prog, segs: document.querySelectorAll("#arco .arco-seg").length }));
    certo(f.refez, "o lançamento devia refazer o arco no meio da abertura");
    igual(f.segs, 3, "pedaços do arco depois do primeiro gasto em Objetivos");
    certo(f.antes < f.fim * 0.9, "o teste chegou tarde: o marcador já estava em " + f.antes + " de " + f.fim);
    certo(f.depois - f.antes < f.fim * 0.15, "o marcador saltou de " + f.antes + " para " + f.depois + " (fim " + f.fim + ")");
    certo(f.opDepois >= f.opAntes - 0.15, "o arco refeito apagou: opacidade " + f.opAntes + " → " + f.opDepois);
    // a entrada do arco continua de onde estava: o lançamento chega com ela ainda correndo, e o arco refeito segue do mesmo
    // ponto (não recomeça, não some e não pula para o fim)
    certo(f.prog0 !== null, "o teste chegou tarde: a entrada do arco já tinha terminado no clique");
    certo(f.prog !== null && f.prog >= f.prog0 - 0.05, "o arco refeito não seguiu a entrada: progresso " + f.prog0 + " → " + f.prog);
  } },
  "Lançamentos seguidos não se atropelam": { movimento: true, fn: async (p) => {
    await comExemplo(p);
    await lancar(p, 10, "Um"); await lancar(p, 20, "Dois"); await lancar(p, 30, "Três");
    await p.espera(1600);
    igual(await p.texto("#inSobra"), "R$ 1.059,30", "sobra depois de três lançamentos");
    igual(await animando(p), 0, "animações que não terminaram");
  } },
  "Meta batida aparece como batida": async (p) => {
    await comExemplo(p); await p.aba("metas");
    certo(!(await cartaoMeta(p, "Viagem")).includes("Meta batida"), "a meta ainda não foi batida");
    await aportar(p, "Viagem", 2500); await p.espera(200);
    certo((await cartaoMeta(p, "Viagem")).includes("Meta batida"), "o cartão devia dizer Meta batida: " + await cartaoMeta(p, "Viagem"));
    igual(await p.avaliar(() => document.querySelectorAll(".faisca").length), 0, "faíscas com movimento desligado");
    await p.aba("inicio"); await p.aba("metas");
    certo((await cartaoMeta(p, "Viagem")).includes("Meta batida"), "continua batida ao reabrir a tela");
  },
  "Meta batida solta faíscas e limpa depois": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.aba("metas");
    await aportar(p, "Viagem", 2500);
    await p.espera(1150);
    certo((await p.avaliar(() => document.querySelectorAll(".faisca").length)) > 0, "nenhuma faísca saiu quando a barra completou");
    // 2.4: o aporte é feito na folha da meta: a comemoração acontece nela, à vista (não no cartão da lista, atrás)
    const onde = await p.avaliar(() => { const f = document.querySelector("#folhaMeta"), fs = [...document.querySelectorAll(".faisca")];
      return { folha: !f.hidden && f.checkVisibility(), naFolha: fs.filter((x) => f.contains(x)).length, fora: fs.filter((x) => !f.contains(x)).length }; });
    certo(onde.folha && onde.naFolha > 0 && onde.fora === 0, "as faíscas nascem dentro da folha da meta à vista: " + JSON.stringify(onde));
    await p.espera(1700);
    igual(await p.avaliar(() => document.querySelectorAll(".faisca").length), 0, "faíscas que ficaram na tela");
    igual(await animando(p), 0, "animações que não terminaram");
    await aportar(p, "Viagem", 10); await p.espera(1300);
    igual(await p.avaliar(() => document.querySelectorAll(".faisca").length), 0, "não comemora de novo uma meta que já estava batida");
  } },
  "Gráfico de faturas anima ao entrar e termina igual": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.aba("cartao"); await abrirT(p, "dProx");
    const nasBarras = () => p.avaliar(() => [...document.querySelectorAll("#cartProj .gb")].reduce((a, g) => a + g.getAnimations().length, 0));
    certo((await nasBarras()) > 0, "as barras das próximas faturas não se moveram");
    await p.espera(1700);
    igual(await nasBarras(), 0, "animações que não terminaram");
    const alturas = await p.avaliar(() => [...document.querySelectorAll("#cartProj .gb")].map((g) => Math.round(g.getBoundingClientRect().height)));
    certo(alturas.length === 6 && alturas.every((h) => h > 0), "barras sem altura no fim: " + alturas.join(","));
  } },
  "Simulador se desenha ao entrar, mas não a cada tecla": { movimento: true, fn: async (p) => {
    await comExemplo(p); await calc(p, "sim");
    const naCurva = () => p.avaliar(() => [...document.querySelectorAll("#simChart .ga-tot, #simChart .ga-bola")].reduce((a, g) => a + g.getAnimations().length, 0));
    certo((await naCurva()) > 0, "a curva do simulador não se desenhou");
    await p.espera(2000);
    igual(await naCurva(), 0, "animações que não terminaram");
    await p.digitar("#simAnos", "8"); await p.espera(100);
    igual(await naCurva(), 0, "mudar um campo não devia animar de novo");
  } },
  "Gráfico dos 6 meses anima ao abrir os Gráficos, e o Mês leva até eles": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.aba("mes");
    igual(await p.avaliar(() => !!document.querySelector("#dGraf, #grafBox")), false, "a sanfona antiga dos gráficos devia sair do Mês");
    await p.clicar('#mesChave [data-aba="graf"]'); await p.espera(60); // 2.4: a chave do Mês (antes, o cartão "Gráficos e comparação")
    igual(await p.abaAtual(), "graficos", "a chave do Mês leva aos Gráficos");
    certo(await p.visivel("#gSeis svg"), "os 6 meses à vista");
    certo((await p.avaliar(() => [...document.querySelectorAll("#gSeis .gb")].reduce((a, g) => a + g.getAnimations().length, 0))) > 0, "as barras dos 6 meses não se moveram");
  } },
  "Gráficos têm tela própria com cinco leituras": async (p) => {
    await comExemplo(p); await p.aba("graficos");
    // um id repetido faz $(id) achar o elemento errado (o gráfico das formas já tomou o lugar do campo Forma da folha)
    igual(await p.avaliar(() => { const v = {}; document.querySelectorAll("[id]").forEach((e) => { v[e.id] = (v[e.id] || 0) + 1; }); return Object.keys(v).filter((k) => v[k] > 1).join(","); }), "", "ids repetidos na página");
    for (const id of ["gRitmo", "gRosca", "gSeis", "gDias", "gFormas"]) {
      const r = await p.avaliar((id) => { const s = document.querySelector("#" + id + " svg[role='img']"); if (!s) return null; const b = s.getBoundingClientRect(); return { rot: s.getAttribute("aria-label") || "", w: b.width, h: b.height, foco: document.querySelectorAll("#" + id + " [tabindex='0']").length }; }, id);
      certo(r, "#" + id + " não tem o gráfico (svg com role=img)");
      certo(r.w > 100 && r.h > 40, "#" + id + " não aparece: " + JSON.stringify(r));
      certo(r.rot.length > 12, "#" + id + " sem resumo em texto para leitor de tela: " + r.rot);
      igual(r.foco, 1, "#" + id + ": um ponto alcançável pelo Tab (os outros pelas setas)");
    }
    // por forma de pagamento: do maior para o menor (Crédito 120, Pix 110,40, Débito 38,90)
    igual(await p.avaliar(() => [...document.querySelectorAll("#gFormas .g-pt")].map((x) => x.getAttribute("aria-label").split(",")[0]).join(",")), "Crédito,Pix,Débito", "formas de pagamento");
    // as setas de mês trocam o mesmo mês do Mês
    const mesAtual = await p.texto("#mesLabel");
    await p.clicar('#v-mes [data-act="mes-prev"]');
    const anterior = await p.texto("#mesLabel");
    certo(anterior && anterior !== mesAtual, "a seta não trocou o mês dos Gráficos: " + anterior);
    await p.aba("mes");
    igual(await p.texto("#mesLabel"), anterior, "o Mês acompanha o mês escolhido nos Gráficos");
    await p.aba("graficos"); await p.clicar('#v-mes [data-act="mes-hoje"]');
    igual(await p.texto("#mesLabel"), mesAtual, "o botão do meio volta ao mês atual");
    // no PC, os gráficos ficam em duas colunas
    await p.tamanho(1280, 800); await p.recarregar(); await p.aba("graficos");
    const c = await p.avaliar(() => { const r = (id) => { const b = document.getElementById(id).closest("section").getBoundingClientRect(); return { top: Math.round(b.top), left: Math.round(b.left) }; }; return { a: r("gRosca"), b: r("gSeis") }; });
    certo(Math.abs(c.a.top - c.b.top) < 4 && c.b.left - c.a.left > 200, "no PC a rosca e os 6 meses deviam ficar lado a lado: " + JSON.stringify(c));
  },
  "Rosca soma 100% e segue as caixinhas": async (p) => {
    await comExemplo(p); await p.aba("graficos");
    const ler = () => p.avaliar(() => ({
      fatias: [...document.querySelectorAll("#gRosca .gr-fatia")].map((f) => f.getAttribute("stroke")),
      leg: [...document.querySelectorAll("#gRosca .n-legenda li")].map((li) => [...li.children].map((c) => c.textContent.trim()).join(" ").replace(/\s+/g, " ").trim()),
    }));
    let r = await ler();
    igual(r.fatias.join(","), "#E3C98A,#9C9BF5", "uma fatia por caixinha com gasto, na cor dela (Lazer e Dia a dia)");
    certo(r.leg[0].includes("Lazer") && r.leg[0].includes("R$ 291,30") && r.leg[1].includes("Dia a dia") && r.leg[1].includes("R$ 89,40"), "legenda: " + r.leg.join(" | "));
    const soma = (leg) => leg.reduce((a, t) => a + Number((/(\d+)%/.exec(t) || [0, NaN])[1]), 0);
    certo(soma(r.leg) >= 99 && soma(r.leg) <= 101, "as porcentagens da legenda deviam somar 100: " + r.leg.join(" | "));
    // uma caixinha nova com gasto ganha a sua fatia
    await p.clicar("#fab"); await p.clicar('input[name="gCx"][value="objetivos"]');
    await p.digitar("#gValor", "33,33"); await p.digitar("#gDesc", "Presente"); await p.clicar("#gBtn");
    igual(await p.abaAtual(), "graficos", "lançar pelos Gráficos não sai da tela");
    r = await ler();
    igual(r.fatias.length, 3, "três caixinhas com gasto, três fatias");
    certo(soma(r.leg) >= 99 && soma(r.leg) <= 101, "depois de lançar, a soma devia seguir 100: " + r.leg.join(" | "));
  },
  "Calendário: tocar no dia mostra o total e leva à lista do dia": async (p) => {
    await comExemplo(p); await p.aba("graficos");
    const dia = (n) => '#gDias .g-pt[data-dia="' + n + '"]';
    // cada dia fica mais forte quanto maior o gasto: o dia 4 (R$ 120) mais forte que o dia 3 (R$ 18,50) e que um dia sem gasto
    const forca = (n) => p.avaliar((n) => { const c = document.querySelector('#gDias .g-cel[data-dia="' + n + '"]'); return c ? Number((/(\d+(?:\.\d+)?)%/.exec(c.getAttribute("style") || "") || [0, 0])[1]) : -1; }, n);
    const tocar = (q) => p.avaliar((q) => document.querySelector(q).dispatchEvent(new MouseEvent("click", { bubbles: true })), q).then(() => p.espera(150));
    const [f4, f3, f1] = [await forca(4), await forca(3), await forca(1)];
    certo(f4 > f3 && f3 > 0, "intensidade dos dias 4 e 3: " + f4 + " e " + f3);
    certo(f1 >= 0 && f1 < f3, "um dia sem gasto devia ser o mais fraco: " + f1);
    await p.avaliar((q) => document.querySelector(q).dispatchEvent(new PointerEvent("pointerenter")), dia(4));
    certo(await p.visivel("#grafDica"), "a etiqueta não apareceu ao tocar no dia");
    certo((await p.texto("#grafDica")).includes("R$ 120,00"), "total do dia na etiqueta: " + await p.texto("#grafDica"));
    await tocar(dia(4));
    igual(await p.abaAtual(), "mes", "tocar no dia leva ao Mês");
    const lista = await p.texto("#mesLista");
    certo(lista.includes("Show com amigos") && !lista.includes("Uber") && !lista.includes("Livro"), "a lista devia ter só os gastos do dia 4: " + lista);
    certo((await p.texto("#fResumo")).includes("R$ 120,00"), "o total do dia na lista: " + await p.texto("#fResumo"));
    certo(await p.visivel("#fDia"), "a lista devia dizer que está filtrada pelo dia");
    await p.clicar('[data-act="filtro-limpar"]');
    const tudo = await p.texto("#mesLista");
    certo(tudo.includes("Uber") && tudo.includes("Livro"), "limpar os filtros devia trazer o mês inteiro de volta: " + tudo);
    igual(await p.visivel("#fDia"), false, "o filtro do dia some ao limpar");
    // trocar de mês também tira o filtro do dia
    await p.aba("graficos"); await tocar(dia(4));
    certo(await p.visivel("#fDia"), "tocar no dia de novo filtra de novo");
    await p.clicar('#v-mes [data-act="mes-prev"]');
    igual(await p.visivel("#fDia"), false, "o filtro do dia não passa para outro mês");
    // mesmo com "Buscar em todos os meses" marcado, trocar de mês tira o filtro do dia
    await p.clicar('#v-mes [data-act="mes-hoje"]');
    await p.aba("graficos"); await tocar(dia(4));
    await p.avaliar(() => { const c = document.querySelector("#fTodos"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); });
    certo(await p.visivel("#fDia"), "o filtro do dia continua com todos os meses marcado");
    await p.clicar('#v-mes [data-act="mes-prev"]');
    igual(await p.visivel("#fDia"), false, "trocar de mês tira o filtro do dia, também com todos os meses");
    // tirar o filtro do dia pelo × não deixa o foco solto na página
    await p.clicar('#v-mes [data-act="mes-hoje"]');
    await p.aba("graficos"); await tocar(dia(4));
    await p.clicar('[data-act="filtro-dia-tirar"]');
    igual(await p.visivel("#fDia"), false, "o × tira o filtro do dia");
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "mesLista", "o foco vai para a lista depois de tirar o filtro do dia");
  },
  "Calendário: o Mês abre já na lista do dia, sem passar pelo topo": async (p) => {
    // 2.0.5 (visto no celular do Jo-ah): o Mês aparecia no topo, com os números contando, e só depois pulava para a lista
    await comExemplo(p); await p.aba("graficos");
    const r = await p.avaliar(() => new Promise((ok) => {
      const quadros = [];
      const f = () => document.querySelector("#v-mes .filtros");
      document.querySelector('#gDias .g-pt[data-dia="4"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const t0 = performance.now();
      const medir = () => {
        if (!document.getElementById("v-mes").hidden && f()) quadros.push(Math.round(f().getBoundingClientRect().top));
        if (performance.now() - t0 < 500) requestAnimationFrame(medir); else ok({ quadros, alto: innerHeight });
      };
      requestAnimationFrame(medir);
    }));
    certo(r.quadros.length > 0, "o Mês não abriu");
    const longe = r.quadros.filter((t) => t > r.alto / 2 || t < -10);
    certo(!longe.length, "a lista do dia devia estar no alto da tela desde o primeiro quadro; posições do filtro: " + r.quadros.join(", "));
  },
  "2.4: trocar de parte no Mês, ou tocar num dia, com a página rolada, deixa a parte nova à vista": async (p) => {
    await comExemplo(p); await p.aba("graficos");
    const dentro = (sel) => p.avaliar((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.height > 0; }, sel);
    // 1) a pessoa rolou até o calendário e toca num dia: o filtro do dia (#fDia) fica à vista
    await p.avaliar(() => document.querySelector("#gDias").scrollIntoView({ block: "center" }));
    await p.espera(100);
    certo((await p.avaliar(() => scrollY)) > 100, "a página devia estar rolada até o calendário");
    await p.avaliar(() => document.querySelector('#gDias .g-pt[data-dia="4"]').dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await p.espera(200);
    certo(await p.visivel("#fDia"), "o filtro do dia abriu");
    certo(await dentro("#fDia"), "o filtro do dia (#fDia) devia estar dentro da janela depois de tocar no dia rolado");
    certo(await dentro("#mesChave"), "a chave do Mês também devia estar à vista depois de tocar no dia");
    // 2) trocar de parte com a página rolada: a chave fica à vista
    await p.avaliar(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await p.espera(100);
    await p.clicar('#mesChave [data-aba="graf"]'); await p.espera(150);
    certo(await dentro("#mesChave"), "a chave do Mês devia estar à vista depois de trocar para Gráficos");
    await p.avaliar(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await p.espera(100);
    await p.clicar('#mesChave [data-aba="resumo"]'); await p.espera(150);
    certo(await dentro("#mesChave"), "a chave do Mês devia estar à vista depois de trocar para o Resumo");
  },
  "Tocar num ponto mostra o valor": async (p) => {
    await comExemplo(p); await p.aba("graficos");
    const fechar = () => p.avaliar(() => document.querySelector("#v-mes h2").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    for (const q of ['#gRitmo .g-pt[tabindex="0"]', "#gRosca .g-pt", "#gSeis .g-pt:last-child", '#gDias .g-pt[data-dia="4"]', "#gFormas .g-pt"]) {
      await fechar();
      igual(await p.visivel("#grafDica"), false, "a etiqueta devia sumir ao tocar fora (" + q + ")");
      certo(await p.avaliar((q) => { const e = document.querySelector(q); if (!e) return false; e.dispatchEvent(new PointerEvent("pointerenter")); return true; }, q), "não achei o ponto " + q);
      certo(await p.visivel("#grafDica"), "pointerenter não mostrou a etiqueta em " + q);
      const t1 = await p.texto("#grafDica");
      certo(t1.includes("R$"), "a etiqueta devia ter o valor em " + q + ": " + t1);
      await fechar();
      await p.avaliar((q) => document.querySelector(q).focus(), q);
      certo(await p.visivel("#grafDica"), "o foco não mostrou a etiqueta em " + q);
      igual(await p.texto("#grafDica"), t1, "a mesma etiqueta pelo foco em " + q);
      const rot = await p.avaliar((q) => document.querySelector(q).getAttribute("aria-label"), q);
      certo(rot && rot.includes("R$"), "o ponto devia ter o valor em texto para leitor de tela: " + rot);
    }
    // uma etiqueta só, reaproveitada
    igual(await p.avaliar(() => document.querySelectorAll("#grafDica, .n-dica").length), 1, "etiquetas na página");
    // teclado: as setas andam entre os pontos do mesmo gráfico
    await p.avaliar(() => document.querySelector("#gSeis .g-pt").focus());
    await tecla(p, "ArrowRight");
    igual(await p.avaliar(() => document.activeElement.dataset.i + "/" + document.activeElement.getAttribute("tabindex")), "1/0", "a seta para a direita vai ao próximo mês");
    igual(await p.avaliar(() => document.querySelectorAll('#gSeis [tabindex="0"]').length), 1, "só um ponto do gráfico fica no Tab");
    await p.avaliar(() => document.querySelector('#gDias .g-pt[data-dia="4"]').focus());
    await tecla(p, "ArrowDown");
    igual(await p.avaliar(() => document.activeElement.dataset.dia), "11", "no calendário, a seta para baixo desce uma semana");
    // Esc com a etiqueta aberta só fecha a etiqueta; o Esc seguinte é o de sempre (volta um passo)
    certo(await p.visivel("#grafDica"), "a etiqueta devia estar aberta no dia 11");
    await tecla(p, "Escape"); await p.espera(300);
    igual(await p.visivel("#grafDica"), false, "Esc devia fechar a etiqueta");
    igual(await p.abaAtual(), "graficos", "o Esc que fecha a etiqueta não sai dos Gráficos");
    // a barra de endereço do celular sumindo dispara resize sem mudar a largura: a etiqueta fica
    await p.avaliar(() => document.querySelector("#gSeis .g-pt").dispatchEvent(new PointerEvent("pointerenter")));
    await p.avaliar(() => window.dispatchEvent(new Event("resize"))); await p.espera(250);
    certo(await p.visivel("#grafDica"), "um resize sem mudar a largura não devia fechar a etiqueta");
    await p.tamanho(340, 780); await p.espera(250);
    igual(await p.visivel("#grafDica"), false, "mudar a largura fecha a etiqueta");
    await p.tamanho(360, 780); await p.espera(250);
    // Ritmo: os dias são estreitos demais para o dedo; o toque escolhe o dia mais próximo de onde caiu, e só a área toda recebe o toque
    const pe = await p.avaliar(() => [...document.querySelectorAll("#gRitmo .g-pt")].filter((x) => getComputedStyle(x).pointerEvents !== "none").length);
    igual(pe, 0, "os pontos estreitos do Ritmo não recebem o toque um por um");
    const dia5 = await p.avaliar(() => {
      const area = document.querySelector("#gRitmo .g-area"); if (!area) return "sem área de toque";
      const r5 = document.querySelector('#gRitmo .g-pt[data-i="4"] .g-ancora').getBoundingClientRect(), r6 = document.querySelector('#gRitmo .g-pt[data-i="5"] .g-ancora').getBoundingClientRect();
      const x = (r5.left + r5.width / 2) * 0.62 + (r6.left + r6.width / 2) * 0.38, ar = area.getBoundingClientRect(), y = ar.top + ar.height / 2;
      area.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: x, clientY: y, pointerType: "touch" }));
      return document.querySelector("#grafDica").hidden ? "etiqueta fechada" : document.querySelector("#grafDica").textContent;
    });
    certo(/^dia 5(?!\d)/.test(dia5), "tocar perto do dia 5 devia mostrar o dia 5: " + dia5);
  },
  "Gráficos de mês vazio mostram convite, sem NaN": async (p) => {
    const casos = [
      ["mês sem lançamento", { onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Casa", cor: "#9C9BF5" }], limitesPadrao: { a: 1000 } }],
      ["sem caixinhas", { onboarded: true, guiaVisto: true, caixinhas: [], limitesPadrao: {} }],
      ["caixinha sem limite", { onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Avulsos", cor: "#9C9BF5" }], limitesPadrao: { a: 0 } }],
      ["mês antes do exemplo", null],
    ];
    for (const [nome, estado] of casos) {
      if (estado) { await p.avaliar((e) => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(e)), estado); await p.recarregar(); await p.aba("graficos"); }
      else { await p.avaliar(() => localStorage.clear()); await p.recarregar(); await comExemplo(p); await p.aba("graficos"); await p.clicar('#v-mes [data-act="mes-prev"]'); }
      const r = await p.avaliar(() => {
        const v = document.querySelector("#mesPGraf");
        const attrs = [...v.querySelectorAll("*")].flatMap((e) => [...e.attributes].map((a) => a.value)).filter((x) => /NaN|Infinity|undefined/.test(x));
        const cont = ["gRitmo", "gRosca", "gSeis", "gDias", "gFormas"].map((id) => { const e = document.getElementById(id); const vis = e && e.getClientRects().length > 0; return vis && !e.querySelector("svg, .n-vazio") ? id : ""; }).filter(Boolean);
        return { txt: (v.textContent.match(/.{0,30}(NaN|Infinity|undefined).{0,30}/) || [""])[0], attrs: attrs.join(" | "), vazios: cont.join(",") };
      });
      igual(r.txt, "", "texto quebrado nos Gráficos (" + nome + ")");
      igual(r.attrs, "", "atributos quebrados nos Gráficos (" + nome + ")");
      igual(r.vazios, "", "gráfico à vista sem desenho nem estado vazio (" + nome + ")");
      certo(await p.visivel("#gConvite.n-vazio"), "o convite a lançar devia aparecer (" + nome + ")");
      certo(await p.visivel('#gConvite [data-act="gasto-novo"]'), "o convite devia ter o botão de lançar (" + nome + ")");
    }
    await p.clicar('#gConvite [data-act="gasto-novo"]');
    certo(await p.visivel("#fGasto"), "o convite abre a folha de lançar");
    // sem limite não há ritmo a passar: a linha do gasto não fica na cor de alerta
    await p.avaliar(() => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Avulsos", cor: "#9C9BF5" }], limitesPadrao: { a: 0 }, meses: { [k]: { gastos: [{ id: "g1", valor: 30, descricao: "Pão", caixinha: "a", forma: "Pix", data: k + "-01" }] } } }));
    });
    await p.recarregar(); await p.aba("graficos");
    igual(await p.avaliar(() => document.querySelector("#gRitmo .ga-tot").getAttribute("stroke")), "var(--accent)", "linha do ritmo sem limite");
  },
  "Financiamento mostra o saldo devedor de SAC e PRICE": async (p) => {
    await comExemplo(p); await calc(p, "fin");
    await p.digitar("#iValor", "250000"); await p.digitar("#iEntrada", "50000"); await p.digitar("#iJuros", "12,682503"); await p.digitar("#iAnos", "20");
    await p.digitar("#iCorr", "0"); await p.digitar("#iRenda", ""); await p.digitar("#iExtra", "");
    const curvas = () => p.avaliar(() => {
      const b = document.querySelector("#finSaldo .g-base"), base = b ? Number(b.getAttribute("y1")) : NaN;
      return [...document.querySelectorAll("#finSaldo path[data-serie]")].map((c) => { const n = c.getAttribute("d").match(/-?\d+(\.\d+)?/g).map(Number); return { nome: c.dataset.serie, x: n[n.length - 2], y: n[n.length - 1], base }; });
    });
    let c = await curvas();
    certo(await p.avaliar(() => document.querySelectorAll("#finSaldo path").length) >= 2, "o gráfico do saldo devedor devia ter as duas curvas");
    igual(c.map((x) => x.nome).sort().join(","), "PRICE,SAC", "curvas sem amortização extra");
    for (const x of c) certo(Math.abs(x.y - x.base) < 0.5, "a curva " + x.nome + " devia terminar em zero: " + JSON.stringify(x));
    certo(Math.abs(c[0].x - c[1].x) < 0.5, "sem extra, as duas terminam no fim do prazo: " + JSON.stringify(c));
    await p.digitar("#iExtra", "500");
    c = await curvas();
    const por = Object.fromEntries(c.map((x) => [x.nome, x]));
    certo(por["SAC"] && por["PRICE"] && por["SAC sem extra"] && por["PRICE sem extra"], "com extra: as curvas encurtadas e as do prazo contratado: " + c.map((x) => x.nome).join(","));
    for (const x of c) certo(Math.abs(x.y - x.base) < 0.5, "a curva " + x.nome + " devia terminar em zero: " + JSON.stringify(x));
    certo(por["SAC"].x < por["SAC sem extra"].x - 5 && por["PRICE"].x < por["PRICE sem extra"].x - 5, "com extra, a curva termina antes: " + JSON.stringify(c));
    certo(await p.avaliar(() => { const e = document.querySelector("#finSaldo .g-pt"); if (!e) return false; e.dispatchEvent(new PointerEvent("pointerenter")); return true; }), "o saldo devedor devia ter pontos para tocar");
    certo((await p.texto("#grafDica")).includes("R$"), "tocar no saldo devedor mostra o valor: " + await p.texto("#grafDica"));
    await p.digitar("#iValor", "0");
    certo(!/NaN|Infinity|undefined/.test(await p.avaliar(() => document.querySelector("#finSaldo").innerHTML)), "saldo devedor quebrado sem valor");
  },
  "Gráficos novos se desenham ao entrar e terminam iguais": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.aba("graficos"); await p.espera(40);
    const ids = ["gRitmo", "gRosca", "gSeis", "gDias", "gFormas"];
    const vivas = await p.avaliar((ids) => ids.map((id) => id + ":" + document.getElementById(id).getAnimations({ subtree: true }).length), ids);
    for (const v of vivas) certo(Number(v.split(":")[1]) > 0, "o gráfico não se desenhou ao entrar: " + vivas.join(" "));
    const antes = await p.avaliar(() => document.querySelector("#mesPGraf").innerHTML);
    await p.espera(2600);
    igual(await animando(p), 0, "animações que não terminaram (nada anima em laço)");
    igual(await p.avaliar(() => document.querySelector("#mesPGraf").innerHTML), antes, "o desenho no fim devia ser o mesmo do começo");
    const fim = await p.avaliar(() => ({
      fatias: [...document.querySelectorAll("#gRosca .gr-fatia")].map((f) => getComputedStyle(f).strokeDashoffset).join(","),
      dias: [...document.querySelectorAll("#gDias .g-dia")].filter((c) => getComputedStyle(c).opacity !== "1").length,
      barras: [...document.querySelectorAll("#mesPGraf .gb, #mesPGraf .gbd")].filter((g) => getComputedStyle(g).transform !== "none").length,
    }));
    certo(/^(0px,?)+$/.test(fim.fatias), "as fatias deviam terminar inteiras: " + fim.fatias);
    igual(fim.dias, 0, "dias do calendário que não terminaram de aparecer");
    igual(fim.barras, 0, "barras que não terminaram de crescer");
    // sair e voltar desenha de novo; ficar parado não anima nada
    await p.aba("mes"); await p.aba("graficos"); await p.espera(40);
    certo((await p.avaliar(() => document.getElementById("gSeis").getAnimations({ subtree: true }).length)) > 0, "voltar aos Gráficos devia desenhar de novo");
  } },
  "Gráficos legíveis: textos sem sobrepor nem cortar, nos temas noite e dia (prints)": async (p) => {
    // meses com dados, um estourado, nome comprido de caixinha e de forma de pagamento, valores grandes
    await p.avaliar(() => {
      const pad = (n) => String(n).padStart(2, "0"), d = new Date();
      const mes = (i) => { const x = new Date(d.getFullYear(), d.getMonth() + i, 1); return x.getFullYear() + "-" + pad(x.getMonth() + 1); };
      const caixinhas = [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "dia", nome: "Dia a dia", cor: "#9C9BF5" }, { id: "mercado", nome: "Supermercado, padaria e feiras", cor: "#8FD3B4" }, { id: "obj", nome: "Objetivos", cor: "#C9A6F5" }];
      const formas = ["Pix", "Crédito", "Débito", "Vale-refeição do trabalho", "Dinheiro"];
      const meses = {}; let n = 0;
      for (let i = -5; i <= 0; i++) {
        const k = mes(i), fator = i === -2 ? 1.6 : i === 0 ? 1.25 : 0.7 + (i + 5) * 0.05, ate = i === 0 ? Math.max(1, d.getDate()) : 28;
        const gastos = [];
        for (let j = 0; j < 14; j++) gastos.push({ id: "g" + n++, valor: Math.round((20 + ((j * 37) % 140)) * fator * 100) / 100 * (j === 3 && (i === 0 || i === -2) ? 12 : 1), descricao: "Gasto " + j, caixinha: caixinhas[j % 4].id, forma: formas[j % 5], data: k + "-" + pad(1 + ((j * 5) % ate)) });
        meses[k] = { gastos };
      }
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas, limitesPadrao: { lazer: 700, dia: 500, mercado: 900, obj: 300 }, meses }));
    });
    const ruins = (sel) => p.avaliar((sel) => {
      const saida = [];
      document.querySelectorAll(sel + " svg.n-graf-d").forEach((s) => {
        if (!s.getClientRects().length) return;
        const caixa = s.getBoundingClientRect(), dono = s.closest("[id]").id;
        const ts = [...s.querySelectorAll("text")].filter((t) => t.textContent.trim() && getComputedStyle(t).visibility !== "hidden").map((t) => ({ t: t.textContent, r: t.getBoundingClientRect() }));
        ts.forEach((a, i) => {
          if (a.r.left < caixa.left - 1 || a.r.right > caixa.right + 1 || a.r.top < caixa.top - 1 || a.r.bottom > caixa.bottom + 1) saida.push(dono + ": \"" + a.t + "\" sai da caixa");
          ts.slice(i + 1).forEach((b) => { const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (w > 1 && h > 1) saida.push(dono + ": \"" + a.t + "\" cobre \"" + b.t + "\""); });
        });
      });
      document.querySelectorAll(sel + " .n-legenda li, " + sel + " .n-vazio").forEach((li) => { if (li.getClientRects().length && li.scrollWidth > li.clientWidth + 1) saida.push("legenda estoura: " + li.textContent.trim()); });
      return saida;
    }, sel);
    const larga = () => p.avaliar(() => { const s = document.createElement("style"); s.id = "fonteLarga"; s.textContent = ".n-graf text,.n-legenda{letter-spacing:.06em}"; document.head.appendChild(s); });
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })), tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) {
        await p.tamanho(w, h); await p.recarregar();
        for (const [caso, ir] of [["estourado", null], ["anterior", "mes-prev"], ["vazio", "mes-next"]]) {
          await p.aba("graficos"); await p.clicar('#v-mes [data-act="mes-hoje"]');
          if (ir) await p.clicar('#v-mes [data-act="' + ir + '"]');
          if (w === 320) await larga(); // a fonte do Linux é mais larga: os textos precisam de folga
          const sobra = await p.avaliar(() => document.documentElement.scrollWidth - innerWidth);
          certo(sobra <= 0, `os Gráficos passam ${sobra}px da largura em ${w}px (${caso}, ${tema})`);
          const r = await ruins("#mesPGraf");
          igual(r.join(" | "), "", `textos dos Gráficos em ${w}px (${caso}, ${tema})`);
          // o último dia do mês tem rótulo embaixo do Ritmo (quando falta lugar, sai o 28, não o último)
          const ult = await p.avaliar(() => { const n = document.querySelector("#gRitmo")._graf.op.rotulos.length; return { n, tem: [...document.querySelectorAll("#gRitmo svg.n-graf-d text")].some((t) => t.textContent.trim() === String(n)) }; });
          certo(ult.tem, `o rótulo do último dia (${ult.n}) sumiu do Ritmo em ${w}px (${caso}, ${tema})`);
          // na comparação com o mês anterior, o sinal não fica sozinho numa linha
          const quebra = await p.avaliar(() => [...document.querySelectorAll("#gCompBox .cmp-h .num")].filter((e) => { const rg = document.createRange(); rg.selectNodeContents(e); return new Set([...rg.getClientRects()].map((r) => Math.round(r.top))).size > 1; }).map((e) => e.textContent));
          igual(quebra.join(" | "), "", `diferença da comparação quebrada em duas linhas em ${w}px (${caso}, ${tema})`);
          await p.print(`22-graficos-${caso}-${tema}-${w}`, true);
        }
        await calc(p, "fin"); await p.digitar("#iExtra", "800");
        if (w === 320) await larga();
        igual((await ruins("#c-fin")).join(" | "), "", `textos do saldo devedor em ${w}px (${tema})`);
        await p.avaliar(() => document.querySelector("#finSaldo").scrollIntoView({ block: "center" }));
        await p.print(`22-financiamento-${tema}-${w}`);
        await p.digitar("#iExtra", "");
        await p.aba("cartao"); igual((await ruins("#v-cartao")).join(" | "), "", `textos das próximas faturas em ${w}px (${tema})`);
        await calc(p, "sim"); igual((await ruins("#c-sim")).join(" | "), "", `textos do simulador em ${w}px (${tema})`);
        await p.aba("inicio"); igual((await ruins("#v-inicio")).join(" | "), "", `textos dos gráficos do Início em ${w}px (${tema})`);
        if (w === 1280) await p.print(`22-inicio-pc-${tema}`, true);
      }
    }
  },
  "Cartões: avisa que não se digita dado do cartão": async (p) => {
    await p.aba("cartao");
    certo((await p.texto("#ktAviso")).includes("nunca pede número, validade nem código de segurança"), "faltou o aviso no cadastro de cartões");
    certo((await p.texto('label:has(#ktNome)')).startsWith("Apelido do cartão"), "o campo devia pedir um apelido");
    await p.aba("ajustes");
    certo((await p.texto("#bkpDica")).includes("Crie a pasta “Orolon Caixinhas” dentro de Documentos"), "faltou a dica de criar uma pasta para o backup");
  },
  "Leitor de tela ouve os valores atuais no Início": async (p) => {
    await comExemplo(p);
    const rotulo = () => p.avaliar(() => document.querySelector('#inCx .n-bloco[data-cx="lazer"]').getAttribute("aria-label").replace(/\s+/g, " "));
    igual(await rotulo(), "Lazer: sobra R$ 408,70 de R$ 700,00", "rótulo do Lazer");
    const dial = await p.avaliar(() => document.querySelector("#inResumo #arco").getAttribute("aria-label"));
    certo(/^25% do limite do mês gasto, com \d+% do mês passado$/.test(dial), "rótulo do arco: " + dial);
    await lancar(p, 50, "Cinema");
    igual(await rotulo(), "Lazer: sobra R$ 358,70 de R$ 700,00", "rótulo do Lazer depois de lançar");
  },
  "Gasto de caixinha que não existe mais entra e sai da sobra": async (p) => {
    await p.avaliar(() => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, caixinhas: [{ id: "a", nome: "Casa", cor: "#9C9BF5" }], limitesPadrao: { a: 1000 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 50, descricao: "Luz", caixinha: "a", forma: "Pix", data: mes + "-01" }, { id: "g2", valor: 100, descricao: "Antigo", caixinha: "fantasma", forma: "Pix", data: mes + "-02" }] } } }));
    });
    await p.recarregar();
    igual(await p.texto("#inSobra"), "R$ 850,00", "sobra com o gasto órfão");
    await p.aba("mes"); await abrirLancT(p);
    await p.clicar('#mesLista .n-lanc[data-id="g2"]'); await p.clicar("#gApagar"); await p.clicar("#gApagar");
    await p.aba("inicio");
    igual(await p.texto("#inSobra"), "R$ 950,00", "sobra depois de apagar o gasto órfão");
  },
  "Abrir em outra aba não gasta a abertura longa": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.aba("mes");
    await p.avaliar(() => { location.reload(); }).catch(() => {});
    await p.espera(900);
    igual(await p.abaAtual(), "mes", "o app reabre na aba Mês");
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura || ""), "", "a abertura longa não devia tocar fora do Início");
    await p.aba("inicio"); await p.espera(150);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "longa", "a longa toca quando o Início aparece");
  } },
  "Caixas de marcar mostram o texto em linha, sem espremer": async (p) => {
    await comExemplo(p);
    await p.tamanho(700, 900);
    for (const [aba, id] of [["calc", "simIR"], ["mes", "fTodos"], ["cartao", "gAss"]]) {
      await p.aba(aba); if (aba === "calc") await p.clicar('[data-calc="sim"]');
      if (aba === "mes") { await mesAbaT(p, "lanc"); await p.clicar("#fFiltros"); certo(await p.visivel("#fTodos"), "todos os meses à vista em Filtros"); } // 2.4: em Lançamentos › Filtros
      if (id === "gAss") { await p.clicar("#fab"); await escolher(p, "#gForma", "Crédito"); } // a caixa de Assinatura mora na folha, em Crédito
      const m = await p.avaliar((id) => { const e = document.getElementById(id); if (!e) return null; const r = e.closest("label").getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; }, id);
      certo(m, "não achei a caixa " + id);
      certo(m.w > 150 && m.h < 60, "o texto da caixa " + id + " está espremido: " + m.w + "x" + m.h);
      if (id === "gAss") await fecharFolhaT(p);
    }
    await calc(p, "sim");
    const fora = await p.avaliar(() => { const s = document.querySelector("#simChart svg").getBoundingClientRect(); return [...document.querySelectorAll("#simChart svg text")].filter((x) => { const r = x.getBoundingClientRect(); return r.right > s.right + 0.5 || r.left < s.left - 0.5; }).map((x) => x.textContent); });
    igual(fora.join(","), "", "textos do gráfico cortados na borda");
    await p.avaliar(() => document.querySelector("#fSim").scrollIntoView()); await p.espera(3600);
    await p.print("08-simulador-largo");
  },
  "Ícone da aba aponta para o ícone novo, com a versão no endereço": async (p) => {
    const r = await p.avaliar(async () => {
      const ls = [...document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')].map((l) => l.getAttribute("href"));
      const svg = await (await fetch(document.querySelector('link[rel="icon"][type="image/svg+xml"]').href)).text();
      return { ls, novo: svg.includes("radialGradient") && !svg.includes("stroke-linecap=\"round\"/><line") };
    });
    certo(r.ls.length >= 2 && r.ls.every((h) => /\?v=\d+$/.test(h)), "os ícones devem ter a revisão (?v=) no endereço: " + r.ls.join(" | "));
    certo(r.novo, "o icon.svg servido não é o ícone novo");
  },
  "Sem movimento: nada anima": async (p) => {
    await comExemplo(p);
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "sobra pronta, sem contar");
    for (const t of ["inicio", "cartao", "metas", "mes", "graficos"]) {
      await p.aba(t); if (t === "graficos") await p.clicar('#v-mes [data-act="mes-prev"]'); // trocar o mês redesenha os gráficos
      igual(await p.avaliar(() => document.getAnimations().filter((a) => !a.animationName || !a.animationName.startsWith("fl-")).length), 0, "animações na aba " + t);
    }
  },
  "Calculadoras: financiamento compara SAC e PRICE": async (p) => {
    await comExemplo(p); await calc(p, "fin");
    igual(await p.texto("#v-calc .eyebrow"), "Calculadoras", "nome da tela");
    // 12,682503% ao ano = 1% ao mês; R$ 200.000 em 240 meses
    await p.digitar("#iValor", "250000"); await p.digitar("#iEntrada", "50000"); await p.digitar("#iJuros", "12,682503"); await p.digitar("#iAnos", "20");
    await p.digitar("#iCorr", "0"); await p.digitar("#iRenda", ""); await p.digitar("#iExtra", "");
    const sac = await p.texto("#finSac"), price = await p.texto("#finPrice");
    certo(sac.includes("R$ 2.833,33") && sac.includes("R$ 841,67") && sac.includes("R$ 441.000,00") && sac.includes("20 anos"), "SAC: " + sac);
    certo(price.includes("R$ 2.202,17") && price.includes("R$ 528.521,") && price.includes("20 anos"), "PRICE: " + price);
    igual(await p.texto("#finAviso"), "", "sem renda não há aviso");
    await p.digitar("#iRenda", "5000");
    certo((await p.texto("#finAviso")).includes("57% no SAC"), "aviso de parcela acima de 30% da renda: " + await p.texto("#finAviso"));
    await p.digitar("#iRenda", "20000");
    igual(await p.texto("#finAviso"), "", "parcela dentro de 30% da renda não avisa");
    await p.digitar("#iExtra", "500");
    const sac2 = await p.texto("#finSac");
    certo(!sac2.includes("20 anos") && sac2.includes("economiza"), "amortização extra devia encurtar o prazo e dizer a economia: " + sac2);
    certo((await p.texto("#finPrice")).includes("economiza"), "PRICE com extra: " + await p.texto("#finPrice"));
    await p.digitar("#iValor", "0"); // entradas vazias ou absurdas não quebram a conta
    certo(!/NaN|Infinity|undefined/.test(await p.texto("#c-fin")), "conta quebrada: " + await p.texto("#c-fin"));
    await p.digitar("#iValor", "250000"); await p.digitar("#iJuros", "0"); await p.digitar("#iExtra", "");
    certo((await p.texto("#finPrice")).includes("R$ 833,33"), "sem juros a parcela é o valor dividido pelo prazo: " + await p.texto("#finPrice"));
    await p.print("12-financiamento");
    await p.tamanho(900, 800); await p.espera(150); await p.print("12-financiamento-pc");
    const sobra = await p.avaliar(() => document.documentElement.scrollWidth - window.innerWidth);
    certo(sobra <= 0, "a tela passa " + sobra + "px da largura no PC");
  },
  "Financiamento com correção: a parcela acompanha o índice e a dívida fecha no prazo": async (p) => {
    await comExemplo(p); await calc(p, "fin");
    await p.digitar("#iValor", "250000"); await p.digitar("#iEntrada", "50000"); await p.digitar("#iJuros", "12,682503"); await p.digitar("#iAnos", "20");
    await p.digitar("#iCorr", "5"); await p.digitar("#iRenda", ""); await p.digitar("#iExtra", "");
    const sac = await p.texto("#finSac"), price = await p.texto("#finPrice");
    certo(sac.includes("20 anos") && price.includes("20 anos"), "com correção e sem extra o prazo continua o contratado: " + sac + " | " + price);
    certo(!sac.includes("R$ 441.000,00"), "a correção devia aumentar o total pago: " + sac);
  },
  "Simuladores ficam em Calculadoras e Metas leva até eles": async (p) => {
    await comExemplo(p); await p.aba("metas");
    igual(await p.avaliar(() => !!document.querySelector("#v-metas #simChart, #v-metas #fPmt")), false, "os simuladores ainda estão em Metas");
    await p.clicar('#v-metas [data-act="simular"]');
    igual(await p.abaAtual(), "calc", "o atalho abre Calculadoras");
    certo(await p.visivel("#simChart svg"), "o simulador de juros devia estar à vista");
    certo((await p.texto("#simOut")).includes("Total em 5 anos"), "resultado do simulador: " + await p.texto("#simOut"));
    await p.clicar('[data-calc="pmt"]');
    certo((await p.texto("#pmtOut")).includes("Guardar por mês"), "quanto guardar: " + await p.texto("#pmtOut"));
    igual(await p.visivel("#simChart svg"), false, "só uma calculadora por vez");
  },
  "Mês mostra os 8 lançamentos mais recentes e o resto a pedido": async (p) => {
    await comExemplo(p);
    for (let i = 1; i <= 9; i++) await lancar(p, i, "Teste " + i);
    await p.aba("mes"); await abrirLancT(p);
    const itens = () => p.avaliar(() => document.querySelectorAll("#mesLista .item").length);
    const total = await p.avaliar(() => { const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); return JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses[k].gastos.length; });
    certo(total > 8, "o exemplo devia ter mais de 8 gastos: " + total);
    igual(await itens(), 8, "lançamentos à vista");
    certo((await p.texto("#mesLista")).includes("Teste 9"), "os mais recentes ficam à vista");
    igual(await p.texto('[data-act="lista-toda"]'), "Mostrar todos (" + (total + 2) + ")", "botão de mostrar todos");
    await p.digitar("#fBusca", "Teste"); await p.espera(100);
    igual(await itens(), 9, "a busca mostra todos os resultados");
    await p.digitar("#fBusca", ""); await p.espera(100);
    await p.clicar('[data-act="lista-toda"]');
    igual(await itens(), total + 2, "todos os lançamentos depois de pedir (mais as 2 parcelas do exemplo)");
    igual(await p.texto('[data-act="lista-toda"]'), "Mostrar só os mais recentes", "botão de recolher");
    await p.aba("inicio"); await p.aba("mes");
    igual(await itens(), 8, "ao voltar para a tela, a lista está curta de novo");
  },
  "Início avisa o que vence nos próximos 7 dias": async (p) => {
    await fixarHoje(p, "2027-03-10"); // as datas do estado são relativas a "hoje": com o dia fixo o teste não depende do fim do mês
    await semearContas(p);
    await p.recarregar();
    await p.aba("mes");
    certo(await p.visivel("#mesContas"), "a lista das contas está visível no Mês");
    const t = await p.texto("#mesContas");
    certo(t.includes("Contas do mês"), "o cartão Contas do mês não apareceu: " + t);
    certo(/Fatura Nubank.*vence amanhã.*R\$ 44,90/.test(t), "fatura de amanhã com o total do cartão: " + t);
    certo(/Internet.*vence em 3 dias.*R\$ 100,00/.test(t), "gasto fixo em 3 dias: " + t);
    certo(t.indexOf("Fatura Nubank") < t.indexOf("Internet"), "a ordem é pela data: " + t);
    certo(!t.includes("Netflix"), "fixo no crédito não entra (já está na fatura): " + t);
    certo(!t.includes("Academia"), "fixo apagado neste mês não entra: " + t);
    certo(/Seguro.*vence dia 20/.test(t) && !/Seguro.*vence em/.test(t), "o que vence depois de 7 dias mostra só o dia: " + t);
    certo(!t.includes("Fatura Vazio"), "cartão sem compras não tem fatura a pagar: " + t);
    await p.aba("mes");
    await p.print("13-a-vencer");
  },
  "Sem nenhuma conta no mês, o cartão Contas do mês não aparece": async (p) => {
    await p.avaliar(() => { localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 100 } })); });
    await p.recarregar(); await p.aba("mes");
    igual(await p.visivel("#mesContas"), false, "cartão Contas do mês sem contas");
  },
  "Ajustes abre numa lista de partes e mostra uma por vez": async (p) => {
    await comExemplo(p); await p.aba("ajustes");
    igual(await p.avaliar(() => [...document.querySelectorAll("#ajMenu [data-parte]")].map((b) => b.dataset.parte).join(",")), "caixinhas,pagamento,aparencia,pin,dados,lembretes,sobre", "partes dos Ajustes");
    igual(await p.visivel("#cxList"), false, "na lista, nenhuma parte fica aberta");
    await p.print("14-ajustes-lista");
    await p.clicar('#ajMenu [data-parte="aparencia"]');
    igual(await p.avaliar(() => location.hash), "#ajustes/aparencia", "o endereço guarda a parte");
    certo(await p.visivel("#temaBox"), "a parte Aparência devia aparecer");
    igual(await p.visivel("#cxList"), false, "só uma parte por vez");
    igual(await p.visivel("#ajMenu"), false, "a lista some quando uma parte abre");
    // a parte aberta é dita também ao leitor de tela (no PC a lista fica à vista ao lado), não só pela cor
    igual(await p.avaliar(() => [...document.querySelectorAll('#ajMenu [aria-current="true"]')].map((b) => b.dataset.parte).join(",")), "aparencia", "item da parte aberta marcado com aria-current");
    await p.print("14-ajustes-parte");
    await p.recarregar();
    certo(await p.visivel("#temaBox"), "recarregar mantém a parte aberta");
    await p.clicar("#ajVoltar");
    certo(await p.visivel("#ajMenu"), "voltar mostra a lista");
    igual(await p.avaliar(() => document.querySelectorAll('#ajMenu [aria-current]').length), 0, "na lista, nenhuma parte marcada como aberta");
    igual(await p.avaliar(() => location.hash), "#ajustes", "endereço da lista");
    await p.clicar('#ajMenu [data-parte="pin"]');
    await p.avaliar(() => history.back()); // o popstate chega depois: esperar a lista aparecer, sem tempo fixo
    certo(await p.ate(() => { const e = document.querySelector("#ajMenu"); return !!e && e.getBoundingClientRect().height > 0; }), "o voltar do aparelho fecha a parte e mostra a lista");
    await p.aba("mes"); await p.clicar('[data-go="ajustes/caixinhas"]');
    certo(await p.visivel("#cxList"), "o atalho Editar caixinhas abre direto a parte Caixinhas");
    await p.digitar("#cxn-0", "Nome em edição"); await p.clicar("#ajVoltar"); await p.clicar('#ajMenu [data-parte="caixinhas"]');
    igual(await p.avaliar(() => document.querySelector("#cxn-0").value), "Nome em edição", "voltar para a lista não descarta a edição das caixinhas");
    await p.aba("ajustes/lembretes");
    certo((await p.texto("#lembBox")).includes("Contas do mês"), "parte Lembretes: " + await p.texto("#lembBox"));
    await p.tamanho(900, 800); await p.aba("ajustes"); await p.print("14-ajustes-pc");
  },
  "No site nada de Android aparece": async (p) => {
    await comExemplo(p); await p.aba("ajustes/lembretes");
    igual(await p.avaliar(() => !!document.querySelector("#lembLigar")), false, "controle de notificação fora do app");
    igual(await p.avaliar(() => document.documentElement.classList.contains("nativo")), false, "marca de app no site");
    certo(!(await p.avaliar(() => document.querySelector('meta[name="viewport"]').content)).includes("user-scalable=no"), "o zoom continua livre no site");
  },
  "Android: voltar fecha uma coisa por vez e sai do app no Início": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    certo((await p.avaliar(() => document.querySelector('meta[name="viewport"]').content)).includes("user-scalable=no"), "zoom de pinça bloqueado no app");
    const voltar = async () => { await p.avaliar(() => { window.__nativo.voltar(); }); await p.espera(350); };
    await p.aba("mes"); await p.clicar("#fab");
    certo(await p.visivel("#folhaGasto"), "a folha de lançar abriu");
    await voltar();
    igual(await p.visivel("#folhaGasto"), false, "o primeiro voltar fecha só a folha");
    igual(await p.abaAtual(), "mes", "e continua na aba Mês");
    await p.aba("ajustes"); await p.clicar('#ajMenu [data-parte="pin"]');
    await voltar();
    certo(await p.visivel("#ajMenu"), "voltar fecha a parte dos Ajustes");
    await voltar(); await voltar();
    igual(await p.abaAtual(), "inicio", "voltando chega ao Início");
    igual(await p.avaliar(() => window.__nativo.minimizou), 0, "ainda não saiu do app");
    await voltar();
    igual(await p.avaliar(() => window.__nativo.minimizou), 1, "no Início, voltar sai do app");
    await p.aba("ajustes/pin"); await p.avaliar(() => { history.back = () => {}; }); // app reaberto numa aba, sem histórico: o voltar do navegador não faz nada
    await voltar();
    certo(await p.visivel("#ajMenu"), "sem histórico, voltar sobe da parte para a lista de Ajustes");
    await voltar();
    igual(await p.abaAtual(), "inicio", "sem histórico, voltar leva ao Início");
    await p.aba("ajustes/sobre");
    igual(await p.visivel("#atalhosTec"), false, "no app Android a linha dos atalhos de teclado não aparece");
  } },
  "Android: backup, planilha e cópias saem pelo compartilhamento": { nativo: true, fn: async (p) => {
    await comExemplo(p); await p.aba("ajustes/dados");
    const ultima = () => p.avaliar(() => { const c = window.__nativo.chamadas.filter((x) => x[0] === "compartilhar").pop(); return c ? { nome: c[1].nome, tipo: c[1].tipo, tem: String(c[1].texto).slice(0, 4000) } : null; });
    await p.clicar('[data-act="exp"]'); await p.espera(200);
    let c = await ultima();
    igual(await p.visivel("#expShare"), false, "no app sobra um caminho de envio só (o compartilhamento do Android)");
    igual(await p.avaliar(() => document.querySelector('a[href="privacy.html"]').getAttribute("target")), null, "a política de privacidade abre dentro do app, não num navegador sem acesso aos arquivos");
    certo(c && /^caixinhas-backup-\d{4}-\d{2}-\d{2}\.json$/.test(c.nome) && c.tipo === "application/json" && c.tem.includes("caixinhas-orologia"), "backup compartilhado: " + JSON.stringify(c).slice(0, 200));
    igual(await p.texto("#expBox"), "", "sem a caixa de 'o download não começou' no app");
    igual(await p.avaliar(() => localStorage.getItem("caixinhas-orologia-backup")), null, "abrir o compartilhamento não conta como backup feito (a pessoa pode cancelar)");
    await p.clicar('[data-act="csv-tudo"]'); await p.espera(200);
    c = await ultima();
    certo(c && c.nome.endsWith(".csv") && c.tipo.includes("csv") && c.tem.includes("Mercado da semana"), "planilha compartilhada: " + JSON.stringify(c).slice(0, 200));
  } },
  "2.2: no Android só há Enviar backup": { nativo: true, fn: async (p) => {
    await comExemplo(p); await p.aba("ajustes/dados");
    const botoes = await p.avaliar(() => [...document.querySelectorAll('[data-parte="dados"] [data-act="exp"], [data-parte="dados"] [data-act="exp-share"]')].filter((b) => b.offsetParent).map((b) => b.textContent.trim()));
    igual(JSON.stringify(botoes), JSON.stringify(["Enviar backup"]), "um botão só de envio: " + JSON.stringify(botoes));
    await p.clicar('[data-act="exp"]'); await p.espera(200);
    const c = await p.avaliar(() => { const x = window.__nativo.chamadas.filter((y) => y[0] === "compartilhar").pop(); return x ? { nome: x[1].nome, tem: String(x[1].texto).includes("caixinhas-orologia") } : null; });
    certo(c && /\.json$/.test(c.nome) && c.tem, "o botão abre o compartilhar com o arquivo: " + JSON.stringify(c));
  } },
  "2.2: no PC continua Exportar backup e o envio só aparece se o navegador compartilha arquivo": { fn: async (p) => {
    await comExemplo(p); await p.aba("ajustes/dados");
    igual(await p.texto('[data-act="exp"]'), "Exportar backup (.json)", "no PC o botão baixa o .json");
    const pode = await p.avaliar(() => { try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['{}'], 'a.json', { type: 'application/json' })] })); } catch (e) { return false; } });
    igual(await p.visivel("#expShare"), pode, "Enviar backup aparece só quando o navegador compartilha arquivo");
  } },
  "Android: pasta com cópias de outro aparelho pergunta antes e nunca as apaga": { nativo: true, fn: async (p) => {
    const outro = "caixinhas-backup-2026-01-01-zzzz.json";
    await p.avaliar((outro) => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 500 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 30, descricao: "Pão", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } }));
      const antigo = { app: "caixinhas-orologia", caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 500 }, meses: { "2026-01": { gastos: [{ id: "x", valor: 7, descricao: "Antigo", caixinha: "a", forma: "Pix", data: "2026-01-01" }, { id: "y", valor: 8, descricao: "Antigo 2", caixinha: "a", forma: "Pix", data: "2026-01-02" }] } } };
      localStorage.setItem("__pasta", JSON.stringify({ [outro]: JSON.stringify(antigo), "outra-coisa.txt": "x" }));
      localStorage.setItem("caixinhas-orologia-aparelho", JSON.stringify("zzzz")); // celular novo que herdou os dados (e a marca) do antigo pela restauração do Android
    }, outro);
    await p.recarregar(); await p.aba("ajustes/dados");
    const gravacoes = () => p.avaliar(() => window.__nativo.chamadas.filter((x) => x[0] === "gravarBackup").map((x) => x[1]));
    await p.clicar('[data-act="bkp-pasta"]'); await p.espera(300);
    certo((await p.texto("#bkpBox")).includes("já tem uma cópia"), "devia avisar que a pasta já tem cópias: " + await p.texto("#bkpBox"));
    certo((await p.texto("#bkpBox")).includes("de outro aparelho"), "a cópia é de outro aparelho: " + await p.texto("#bkpBox"));
    igual((await gravacoes()).length, 0, "nada é gravado antes da resposta");
    await p.clicar('[data-act="bkp-usar"]'); await p.espera(400);
    const g = await gravacoes();
    igual(g.length, 1, "gravações depois de aceitar a pasta");
    certo(/^caixinhas-backup-\d{4}-\d{2}-\d{2}-[a-z0-9]{4}\.json$/.test(g[0].nome) && g[0].nome.endsWith(g[0].grupo) && g[0].grupo === "-tst1.json" && g[0].manter === 7, "nome com a marca do aparelho: " + JSON.stringify(g[0]));
    certo(await p.avaliar((outro) => outro in JSON.parse(localStorage.getItem("__pasta")), outro), "a cópia do outro aparelho foi apagada");
    await p.recarregar(); await p.aba("ajustes/dados");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “Backup”"), "a pasta continua escolhida depois de reabrir: " + await p.texto("#bkpBox"));
    await p.clicar('[data-act="bkp-ver"]'); await p.espera(300);
    igual(await p.avaliar(() => document.querySelectorAll('#bkpBox [data-act="bkp-doc"]').length), 2, "cópias da pasta (a deste aparelho e a do outro; outros arquivos não contam)");
    await p.avaliar((outro) => [...document.querySelectorAll('[data-act="bkp-doc"]')].find((b) => b.dataset.id === outro).click(), outro); await p.espera(300);
    certo((await p.texto("#impConfirm")).includes("Backup com 2 gastos"), "restaurar a cópia escolhida pede confirmação: " + await p.texto("#impConfirm"));
    await p.clicar('[data-act="bkp-parar"]'); await p.espera(300); await p.recarregar(); await p.aba("ajustes/dados");
    certo(!(await p.texto("#bkpBox")).includes("Gravando na pasta"), "parar de usar a pasta vale depois de reabrir");
  } },
  // A escolha da subpasta no Android é do plugin (Java, só o aparelho prova). Aqui: o app passa a subpasta que o plugin devolve
  // em toda conta com a pasta, mostra o nome que ele dá e guarda a subpasta nova quando o plugin recria uma apagada.
  "Android: Salvar agora na pasta grava na pasta escolhida, sem abrir o compartilhamento": { nativo: true, fn: async (p) => {
    await p.avaliar(() => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 500 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 30, descricao: "Pão", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } }));
      localStorage.setItem("__escolha", JSON.stringify({ uri: "content://arvore", nome: "Backups/Orolon Caixinhas", sub: "doc-sub" }));
    });
    await p.recarregar(); await p.aba("ajustes/dados");
    await p.clicar('[data-act="bkp-pasta"]'); await p.espera(400);
    const conta = (qual) => p.avaliar((qual) => window.__nativo.chamadas.filter((x) => x[0] === qual).length, qual);
    const antes = await conta("gravarBackup");
    await p.clicar('[data-act="bkp-agora"]'); await p.espera(400);
    igual(await conta("gravarBackup"), antes + 1, "o botão gravou uma cópia na pasta");
    igual(await conta("compartilhar"), 0, "sem abrir o compartilhamento");
    certo((await p.texto("#toast")).includes("Backup salvo na pasta “Backups/Orolon Caixinhas”"), "avisa onde salvou: " + await p.texto("#toast"));
  } },
  "Android: a subpasta que o plugin devolve vale para conferir, gravar e listar": { nativo: true, fn: async (p) => {
    const outro = "caixinhas-backup-2026-01-01-zzzz.json";
    await p.avaliar((outro) => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 500 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 30, descricao: "Pão", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } }));
      localStorage.setItem("__escolha", JSON.stringify({ uri: "content://arvore", nome: "Backups/Orolon Caixinhas", sub: "doc-sub" }));
      localStorage.setItem("__pasta", JSON.stringify({ [outro]: "{}" })); // a subpasta que já existia tem a cópia de outro celular
    }, outro);
    await p.recarregar(); await p.aba("ajustes/dados");
    const ult = (qual) => p.avaliar((qual) => (window.__nativo.chamadas.filter((x) => x[0] === qual).pop() || [])[1] || null, qual);
    const gravacoes = () => p.avaliar(() => window.__nativo.chamadas.filter((x) => x[0] === "gravarBackup").length);
    await p.clicar('[data-act="bkp-pasta"]'); await p.espera(300);
    igual(JSON.stringify(await ult("listarBackups")), JSON.stringify({ uri: "content://arvore", sub: "doc-sub" }), "a conferência de cópias olha dentro da subpasta");
    certo((await p.texto("#bkpBox")).includes("A pasta “Backups/Orolon Caixinhas” já tem uma cópia"), "pergunta antes de gravar na subpasta com cópia: " + await p.texto("#bkpBox"));
    igual(await gravacoes(), 0, "nada é gravado antes da resposta");
    await p.clicar('[data-act="bkp-usar"]'); await p.espera(400);
    const g = await ult("gravarBackup");
    igual(g.uri + "|" + g.sub, "content://arvore|doc-sub", "a gravação vai para a subpasta");
    certo(await p.avaliar((outro) => outro in JSON.parse(localStorage.getItem("__pasta")), outro), "a cópia do outro aparelho foi apagada");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “Backups/Orolon Caixinhas”"), "nome que o plugin deu: " + await p.texto("#bkpBox"));
    // a pessoa apagou a subpasta e o plugin criou outra ao gravar: o app guarda a nova para as próximas vezes
    await p.avaliar(() => localStorage.setItem("__devolve", JSON.stringify({ sub: "doc-sub-2" })));
    await lancar(p, 12, "Café"); await p.espera(1900);
    await p.avaliar(() => localStorage.removeItem("__devolve"));
    await p.recarregar(); await p.espera(1900);
    igual((await ult("gravarBackup") || {}).sub, "doc-sub-2", "depois de reabrir, grava na subpasta recriada");
    await p.aba("ajustes/dados");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “Backups/Orolon Caixinhas”"), "o nome continua: " + await p.texto("#bkpBox"));
    await p.clicar('[data-act="bkp-ver"]'); await p.espera(300);
    igual((await ult("listarBackups") || {}).sub, "doc-sub-2", "ver cópias da pasta olha a subpasta");
  } },
  "Android: a pasta escolhida antes desta versão (sem subpasta) continua igual": { nativo: true, fn: async (p) => {
    await p.avaliar(() => {
      const d = new Date(), mes = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 500 },
        meses: { [mes]: { gastos: [{ id: "g1", valor: 30, descricao: "Pão", caixinha: "a", forma: "Pix", data: mes + "-01" }] } } }));
      localStorage.setItem("caixinhas-orologia-pasta", JSON.stringify({ uri: "content://pasta-de-teste", nome: "Backup" }));
    });
    await p.recarregar(); await p.espera(1900);
    const g = await p.avaliar(() => (window.__nativo.chamadas.filter((x) => x[0] === "gravarBackup").pop() || [])[1] || null);
    certo(g, "devia gravar na pasta guardada");
    igual(JSON.stringify([g.uri, "sub" in g ? g.sub : "sem"]), JSON.stringify(["content://pasta-de-teste", "sem"]), "grava na pasta de sempre, sem subpasta");
    igual(await p.avaliar(() => localStorage.getItem("caixinhas-orologia-pasta")), JSON.stringify({ uri: "content://pasta-de-teste", nome: "Backup" }), "o que estava guardado não muda");
    await p.aba("ajustes/dados");
    certo((await p.texto("#bkpBox")).includes("Gravando na pasta “Backup”"), "nome de sempre: " + await p.texto("#bkpBox"));
  } },
  "Android: lembretes pedem permissão só ao ligar e não mostram valores": { nativo: true, fn: async (p) => {
    await semearContas(p); await p.recarregar(); await p.espera(1000);
    const N = () => p.avaliar(() => ({ pediu: window.__nativo.pediu, ag: window.__nativo.agendadas }));
    igual((await N()).pediu, 0, "abrir o app não pede permissão");
    igual((await N()).ag.length, 0, "nada agendado com o lembrete desligado");
    await p.aba("ajustes/lembretes");
    const marcar = async (v) => { await p.avaliar((v) => { const c = document.querySelector("#lembLigar"); c.checked = v; c.dispatchEvent(new Event("change", { bubbles: true })); }, v); await p.espera(400); };
    await marcar(true);
    let n = await N();
    igual(n.pediu, 1, "a permissão é pedida ao ligar");
    certo(n.ag.length >= 2, "notificações agendadas: " + n.ag.length);
    igual(new Set(n.ag.map((x) => x.id)).size, n.ag.length, "uma notificação por dia, sem repetir");
    certo(n.ag.every((x) => x.at > Date.now()), "nada agendado para o passado");
    certo(n.ag.some((x) => x.body === "Vence amanhã: Internet"), "aviso do gasto fixo, 1 dia antes: " + n.ag.map((x) => x.body).join(" | "));
    certo(n.ag.some((x) => x.body.includes("Fatura Nubank")), "aviso da fatura: " + n.ag.map((x) => x.body).join(" | "));
    certo(!n.ag.some((x) => /R\$|Netflix|\d,\d\d/.test(x.body)), "sem valores nem contas que não entram: " + n.ag.map((x) => x.body).join(" | "));
    const d9 = n.ag.find((x) => x.body === "Vence amanhã: Internet"); igual(new Date(d9.at).getHours(), 9, "hora padrão");
    await p.avaliar(() => { const s = document.querySelector("#lembAntes"); s.value = "0"; s.dispatchEvent(new Event("change", { bubbles: true })); }); await p.espera(400);
    n = await N();
    certo(n.ag.some((x) => x.body === "Vence hoje: Internet") && !n.ag.some((x) => x.body.includes("amanhã")), "mudar a antecedência refaz os avisos: " + n.ag.map((x) => x.body).join(" | "));
    await p.recarregar(); await p.espera(1200);
    certo((await N()).ag.length >= 2, "ao reabrir o app os avisos são refeitos");
    await p.aba("ajustes/lembretes");
    igual(await p.avaliar(() => document.querySelector("#lembLigar").checked), true, "o lembrete continua ligado");
    await marcar(false);
    igual((await N()).ag.length, 0, "desligar cancela os avisos");
    await p.avaliar(() => { localStorage.removeItem("__perm"); window.__nativo.responder = "denied"; });
    await marcar(true);
    igual(await p.avaliar(() => document.querySelector("#lembLigar").checked), false, "sem permissão, o controle volta para desligado");
    certo((await p.texto("#lembEstado")).includes("não deixou"), "explica como liberar: " + await p.texto("#lembEstado"));
    igual((await N()).ag.length, 0, "sem permissão, nada é agendado");
    await p.print("15-lembretes-android");
  } },
  "Android: salvar manda a sobra ao widget; com PIN não manda valores": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    const widgets = () => p.avaliar(() => window.__nativo.chamadas.filter((x) => x[0] === "widget").map((x) => x[1]));
    const hoje = new Date(), mes = hoje.getFullYear() + "-" + String(hoje.getMonth() + 1).padStart(2, "0");
    const ultimo = new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0).getDate();
    await p.aba("inicio"); await lancar(p, 12.5, "Café"); await p.espera(200);
    let w = (await widgets()).pop();
    certo(w, "lançar um gasto devia mandar os valores ao widget");
    igual(w.mes, mes, "mês mandado ao widget"); igual(w.ultimoDia, ultimo, "último dia do mês"); igual(w.mostrar, true, "sem PIN o widget mostra os valores");
    certo(typeof w.sobra === "string" && /^-?\d+(\.\d+)?$/.test(w.sobra), "sobra em texto com ponto: " + JSON.stringify(w.sobra));
    const naTela = (await p.texto("#inSobra")).replace(/\s/g, " ");
    igual(new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(w.sobra)).replace(/\s/g, " "), naTela, "a sobra do widget é a do Início");
    // ligar o PIN tira os valores do widget na hora, e nenhum salvamento depois volta a mandá-los
    await p.aba("ajustes/pin"); await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]'); await p.espera(400);
    let ws = await widgets(); w = ws.pop();
    certo(w && w.mostrar === false && w.sobra === "" && w.mes === mes, "ao ligar o PIN o widget devia ficar só com o botão: " + JSON.stringify(w));
    const antes = (await widgets()).length;
    await lancar(p, 3, "Bala"); await p.espera(200);
    ws = (await widgets()).slice(antes);
    certo(ws.length >= 1, "salvar com PIN também avisa o widget");
    certo(ws.every((x) => x.mostrar === false && x.sobra === ""), "com PIN nenhum valor vai ao widget: " + JSON.stringify(ws));
    // desligar o PIN devolve os valores
    await p.aba("ajustes/pin"); await p.digitar("#pinAtual", "1234"); await p.clicar('[data-pin="desativar"]'); await p.espera(400);
    w = (await widgets()).pop();
    certo(w && w.mostrar === true && w.sobra !== "", "sem o PIN os valores voltam ao widget: " + JSON.stringify(w));
  } },
  "Android: abrir pelo widget cai na folha de lançar; com PIN, só depois do código": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    const folha = () => p.avaliar(() => !document.querySelector("#folhaGasto").hidden);
    const url = (u) => p.avaliar((u) => window.__nativo.urlAberta({ url: u }), u).then(() => p.espera(300));
    const voltar = async () => { await p.avaliar(() => { window.__nativo.voltar(); }); await p.espera(350); };
    // o app abre de novo do zero (não é um recarregar): o Android cria a tela outra vez
    const abrirDoZero = async () => { await p.avaliar(() => { sessionStorage.clear(); location.href = "/index.html?aberto=" + Date.now(); }).catch(() => {}); await p.espera(1000); };
    // com o app aberto
    await p.aba("mes");
    await url("caixinhas://outra");
    igual(await folha(), false, "outro endereço não abre a folha");
    await url("caixinhas://lancar");
    igual(await folha(), true, "com o app aberto, tocar no widget abre a folha de lançar");
    igual(await p.abaAtual(), "mes", "a folha abre por cima da tela em que o app estava");
    await voltar();
    igual(await folha(), false, "voltar fecha a folha");
    // com o app fechado
    await p.avaliar(() => localStorage.setItem("__launch", JSON.stringify("caixinhas://lancar")));
    await abrirDoZero();
    igual(await folha(), true, "abrindo o app pelo widget, a folha de lançar aparece");
    await voltar(); await p.espera(300);
    igual(await folha(), false, "um voltar fecha a folha (ela abriu uma vez só)");
    await p.recarregar();
    igual(await folha(), false, "o endereço vale uma vez: recarregar não abre a folha de novo");
    await p.avaliar(() => localStorage.removeItem("__launch"));
    await abrirDoZero();
    igual(await folha(), false, "abrir pelo ícone do app não abre a folha");
    // com PIN: primeiro o código, depois a folha
    await p.aba("ajustes/pin"); await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]'); await p.espera(400);
    await p.avaliar(() => localStorage.setItem("__launch", JSON.stringify("caixinhas://lancar")));
    await abrirDoZero();
    certo(await p.visivel("#trava"), "com PIN, o app abre pedindo o código");
    igual(await folha(), false, "a folha não abre antes do código");
    for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`);
    await p.espera(600);
    igual(await p.visivel("#trava"), false, "o código certo destrava");
    igual(await folha(), true, "depois do código, a folha de lançar abre");
    await p.print("27-widget-folha-depois-do-pin");
    await voltar();
    // app aberto, mas travado
    await p.avaliar(() => localStorage.removeItem("__launch"));
    await p.aba("ajustes/pin"); await p.clicar('[data-pin="agora"]');
    await url("caixinhas://lancar");
    igual(await folha(), false, "com o app travado, o toque no widget espera o código");
    for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`);
    await p.espera(600);
    igual(await folha(), true, "destravado, a folha abre");
  } },
  "Android: o toque no widget vale uma vez também ao voltar da política de privacidade": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    const folha = () => p.avaliar(() => !document.querySelector("#folhaGasto").hidden);
    const pronta = () => p.ate(() => document.readyState === "complete" && !!window.TemaCx && !window.__velha);
    await p.avaliar(() => { localStorage.setItem("__launch", JSON.stringify("caixinhas://lancar")); sessionStorage.clear(); location.href = "/index.html?aberto=" + Date.now(); }).catch(() => {});
    await p.espera(1000); await pronta();
    igual(await folha(), true, "aberto pelo widget, a folha aparece");
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(350);
    igual(await folha(), false, "voltar fecha a folha");
    // a política abre dentro do app; voltar dela carrega o index.html de novo, e o Capacitor devolve o mesmo endereço de abertura
    await p.avaliar(() => { window.__velha = true; location.href = "/privacy.html"; }).catch(() => {}); await p.espera(800);
    await p.avaliar(() => history.back()).catch(() => {}); await p.espera(1000); await pronta();
    igual(await folha(), false, "ao voltar da política a folha não abre de novo");
    // o mesmo para uma página carregada de novo de outro jeito, ainda na mesma abertura do app
    await p.avaliar(() => { window.__velha = true; location.href = "/index.html?de-novo=" + Date.now(); }).catch(() => {}); await p.espera(1000); await pronta();
    igual(await folha(), false, "carregar a página de novo na mesma abertura do app não abre a folha");
  } },
  "Android: o PIN que trava com a folha aberta só tira o foco; depois do código a folha está como estava (edição, gasto novo, widget)": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    const folha = () => p.avaliar(() => !document.querySelector("#folhaGasto").hidden);
    const focoNaFolha = () => p.avaliar(() => !!document.activeElement && !!document.activeElement.closest("#folhaGasto"));
    // trava e devolve se algum campo da folha ainda tinha o foco logo depois, antes de a tela se redesenhar
    // (o Chrome tira sozinho o foco de campo escondido só no redesenho seguinte; até lá o teclado ainda digitaria nele)
    let focoNaHora = null;
    const travarAgora = () => p.avaliar(() => { document.querySelector('[data-pin="agora"]').click(); const a = document.activeElement; return !!a && !!a.closest("#folhaGasto"); }).then(async (f) => { focoNaHora = f; await p.espera(300); });
    const codigo = async () => { for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`); await p.espera(600); };
    await p.aba("ajustes/pin"); await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]'); await p.espera(400);
    // 1) edição de um gasto, com o valor mudado e ainda não salvo
    await p.aba("mes"); await abrirLancT(p);
    const id = await p.avaliar(() => [...document.querySelectorAll("#mesLista .n-lanc")].find((b) => b.textContent.includes("Uber")).dataset.id);
    const guardado = () => p.avaliar((id) => { for (const m of Object.values(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses)) for (const g of m.gastos || []) if (g.id === id) return g.valor; return null; }, id);
    await p.clicar('.n-lanc[data-id="' + id + '"]');
    igual(await p.texto("#gHead"), "Editar gasto", "a folha abriu em edição");
    await p.digitar("#gValor", "77,7"); await p.avaliar(() => document.querySelector("#gValor").focus());
    await travarAgora();
    certo(await p.visivel("#trava"), "o PIN travou o app");
    igual(focoNaHora, false, "com o app travado, nenhum campo da folha fica com o foco (o teclado não digita por trás da trava) (na hora da trava)"); igual(await focoNaFolha(), false, "com o app travado, nenhum campo da folha fica com o foco (o teclado não digita por trás da trava)");
    await codigo();
    igual(await folha(), true, "depois do código a folha continua aberta");
    igual(await p.texto("#gHead"), "Editar gasto", "e continua em edição");
    igual(await p.avaliar(() => document.querySelector("#gValor").value), "77,7", "com o valor que a pessoa tinha mudado");
    igual(await guardado(), 18.5, "o gasto guardado não mudou (nada foi salvo nem desfeito)");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    // 2) gasto novo com valor e descrição digitados
    await p.clicar("#fab"); await p.digitar("#gValor", "12,34"); await p.digitar("#gDesc", "Pão de queijo");
    await p.avaliar(() => document.querySelector("#gDesc").focus());
    await travarAgora();
    igual(focoNaHora, false, "travado com a folha nova aberta: sem foco nela (na hora da trava)"); igual(await focoNaFolha(), false, "travado com a folha nova aberta: sem foco nela");
    await codigo();
    igual(await p.texto("#gHead"), "Lançar gasto", "a folha nova continua nova");
    igual(await p.avaliar(() => [document.querySelector("#gValor").value, document.querySelector("#gDesc").value].join("|")), "12,34|Pão de queijo", "o que foi digitado continua lá");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    // 3) folha aberta pelo widget um instante antes de travar: continua lá depois do código
    await p.avaliar(() => window.__nativo.urlAberta({ url: "caixinhas://lancar" })); await p.espera(300);
    igual(await folha(), true, "a folha abriu pelo widget");
    await p.avaliar(() => document.querySelector("#gValor").focus());
    await travarAgora();
    igual(focoNaHora, false, "travado com a folha do widget: sem foco nela (na hora da trava)"); igual(await focoNaFolha(), false, "travado com a folha do widget: sem foco nela");
    await codigo();
    igual(await folha(), true, "depois do código, a folha aberta pelo widget continua ali");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    // 4) o toque no widget com o app já travado: a folha só abre depois do código
    await travarAgora();
    await p.avaliar(() => window.__nativo.urlAberta({ url: "caixinhas://lancar" })); await p.espera(300);
    igual(await folha(), false, "travado, o toque no widget espera o código");
    await codigo();
    igual(await folha(), true, "depois do código, a folha abre");
  } },
  "Android: o toque no widget com o app travado não abre a folha de lançar por cima da folha da caixinha": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    const folha = () => p.avaliar(() => !document.querySelector("#folhaGasto").hidden);
    await p.aba("ajustes/pin"); await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]'); await p.espera(400);
    await p.aba("inicio");
    await p.clicar("#inCx .n-bloco[data-cx]");
    igual(await abertaCx(p), true, "a folha da caixinha abriu");
    await p.avaliar(() => document.querySelector('[data-pin="agora"]').click()); await p.espera(300);
    certo(await p.visivel("#trava"), "o PIN travou o app");
    await p.avaliar(() => window.__nativo.urlAberta({ url: "caixinhas://lancar" })); await p.espera(300);
    for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`);
    await p.espera(600);
    igual(await p.visivel("#trava"), false, "o código destrava");
    igual(await folha(), false, "a folha de lançar não abre por cima da folha da caixinha");
    igual(await abertaCx(p), true, "e a folha da caixinha continua aberta");
  } },
  "Android: os ícones da barra de status seguem o tema (claros no escuro, escuros no claro), desde a abertura": { nativo: true, fn: async (p) => {
    // estilo do plugin SystemBars do Capacitor: "DARK" = ícones claros (para fundo escuro); "LIGHT" = ícones escuros (para fundo claro)
    const ultimo = () => p.avaliar(() => { const b = window.__nativo.barras; return b.length ? b[b.length - 1].style : null; });
    await comExemplo(p);
    igual(await ultimo(), "DARK", "no tema de fábrica (Orologia Noite), ícones claros");
    await p.aba("ajustes/aparencia");
    for (const [id, estilo] of [["dia", "LIGHT"], ["g-ametista", "DARK"], ["g-folha", "LIGHT"], ["g-papel", "LIGHT"], ["g-areia", "LIGHT"], ["g-nevoa", "LIGHT"], ["g-lirio", "LIGHT"], ["noite", "DARK"]]) {
      await p.clicar('#temaBox [data-tm="usar"][data-id="' + id + '"]');
      igual(await ultimo(), estilo, "estilo da barra no tema " + id);
    }
    certo(await p.avaliar(() => window.__nativo.barras.every((b) => !b.bar)), "o estilo vale para as duas barras (status e navegação)");
    // editor de tema: o rascunho manda enquanto é mexido; cancelar volta ao do tema ativo
    await p.clicar('#temaBox [data-tm="criar"]');
    await p.avaliar(() => { const i = document.querySelector("#tm-fundo"); i.value = "#f4f1ea"; i.dispatchEvent(new Event("input", { bubbles: true })); });
    igual(await ultimo(), "LIGHT", "rascunho com fundo claro: ícones escuros enquanto mexe");
    await p.clicar('[data-tm="cancelar"]');
    igual(await ultimo(), "DARK", "cancelar volta ao estilo do tema ativo");
    // na abertura: com um tema claro guardado, o primeiro pedido já é o certo, antes de a página aparecer
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: "g-lirio", meus: [] })));
    await p.recarregar();
    const ab = await p.avaliar(() => window.__nativo.barras);
    certo(ab.length >= 1 && ab[0].style === "LIGHT" && !ab[0].corpo, "na abertura o primeiro estilo é o do tema claro, pedido antes do corpo da página: " + JSON.stringify(ab));
    certo(ab.every((b) => b.style === "LIGHT"), "nada pede ícones claros na abertura de um tema claro: " + JSON.stringify(ab));
    // um app sem o plugin (versão antiga) abre igual
    await p.injetar("if (window.Capacitor && window.Capacitor.Plugins) delete window.Capacitor.Plugins.SystemBars;"); // roda depois do Capacitor de mentira
    await p.recarregar(); await p.aba("inicio");
    certo(await p.visivel("#inSobra"), "sem o plugin de barras o app abre normalmente");
  } },
  "No site o app não pede estilo de barra ao sistema": async (p) => {
    // um Capacitor de mentira que diz não ser o app: nada pode ser pedido a ele
    await p.injetar("window.__barras = []; window.Capacitor = { isNativePlatform: () => false, Plugins: { SystemBars: { setStyle: async (o) => { window.__barras.push(o); } } } };");
    await p.recarregar();
    await comExemplo(p);
    await p.aba("ajustes/aparencia");
    await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]');
    igual(await p.avaliar(() => window.__barras.length), 0, "no site nenhum estilo de barra é pedido");
  },
  // Em WebView anterior à 140 a página não passa por trás da barra: a faixa mostra o fundo da janela nativa. Desde a 2.0.1 o app
  // pinta esse fundo com a cor do tema (corDaJanela), então os ícones seguem o tema também aí. Antes o app pedia "DEFAULT" (ícones
  // pelo modo do sistema): no celular do Jo-ah, em modo escuro, o tema claro ficou com ícones claros sobre a faixa clara (20/11/2026).
  "Android: em WebView anterior à 140 os ícones das barras seguem o tema (a faixa tem a cor do tema)": { nativo: true, fn: async (p) => {
    const ua = (v) => `Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ${v} Mobile Safari/537.36" });`;
    const estilos = () => p.avaliar(() => window.__nativo.barras.map((b) => b.style));
    const ultimo = async () => (await estilos()).pop() || null;
    await p.injetar(ua("Chrome/130.0.6723.107")); await p.recarregar();
    await comExemplo(p);
    igual(await ultimo(), "DARK", "tema escuro numa WebView 130: ícones claros");
    await p.aba("ajustes/aparencia");
    for (const [id, est] of [["dia", "LIGHT"], ["g-lirio", "LIGHT"], ["noite", "DARK"]]) { await p.clicar('#temaBox [data-tm="usar"][data-id="' + id + '"]'); igual(await ultimo(), est, "tema " + id + " numa WebView 130"); }
    certo(!(await estilos()).includes("DEFAULT"), "nada pede DEFAULT: " + JSON.stringify(await estilos()));
    // o celular muda de modo com o app aberto: o Android pode repintar as barras, então o app pede o estilo do tema de novo
    const agora = await p.avaliar(() => matchMedia("(prefers-color-scheme: dark)").matches); // o modo de partida depende do computador
    for (const escuro of [!agora, agora]) {
      const antes = (await estilos()).length;
      await p.modoSistema(escuro); await p.espera(200);
      const depois = await estilos();
      certo(depois.length > antes && depois[depois.length - 1] === "DARK", "mudar o modo do sistema para " + (escuro ? "escuro" : "claro") + " pede de novo o estilo do tema (Noite): " + JSON.stringify(depois.slice(antes)));
    }
    // 140 ou mais: o estilo segue o tema, como antes
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: "g-lirio", meus: [] })));
    await p.injetar(ua("Chrome/140.0.7339.51")); await p.recarregar();
    igual(await ultimo(), "LIGHT", "tema claro numa WebView 140");
    // versão ilegível: fica como antes (segue o tema)
    await p.injetar(ua("Navegador/1")); await p.recarregar();
    igual(await ultimo(), "LIGHT", "tema claro sem versão legível");
  } },
  // Defeito do Orolon Player 1.26.7, confirmado no Caixinhas pelo Jo-ah (20/11/2026): em WebView anterior à 140 o espaço das barras
  // mostra o fundo da janela nativa, que o SystemBars repinta de cinza a cada setStyle e ao girar o celular. O app pinta esse fundo
  // com a cor do tema, sempre depois da repintura.
  "Android: o fundo da janela atrás das barras ganha a cor do tema, depois de cada repintura (sem faixa cinza)": { nativo: true, fn: async (p) => {
    const ua = (v) => `Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => "Mozilla/5.0 (Linux; Android 13; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 ${v} Mobile Safari/537.36" });`;
    const estado = () => p.avaliar(() => {
      const o = window.__nativo.ordem, i = o.map((x) => x.startsWith("janela:")).lastIndexOf(true), j = o.map((x) => x.startsWith("barras:")).lastIndexOf(true);
      return { cor: i >= 0 ? o[i].slice(7) : null, depois: i > j, fundo: document.querySelector('meta[name="theme-color"]').content };
    });
    const esperarCor = async (rotulo) => {
      let e; for (let k = 0; k < 40; k++) { e = await estado(); if (e.cor && e.cor.toLowerCase() === e.fundo.toLowerCase() && e.depois) return e; await p.espera(100); }
      certo(false, rotulo + ": " + JSON.stringify(e));
    };
    await p.injetar(ua("Chrome/130.0.6723.107")); await p.recarregar();
    await comExemplo(p);
    await esperarCor("na abertura, a janela fica com o fundo do tema e depois do SystemBars");
    // numa WebView 130 o estilo é sempre DEFAULT (o app não chama o SystemBars de novo), mas a cor da janela muda com o tema
    await p.aba("ajustes/aparencia");
    for (const id of ["dia", "g-lirio", "noite"]) {
      await p.clicar('#temaBox [data-tm="usar"][data-id="' + id + '"]');
      const e = await esperarCor("tema " + id);
      certo(/^#[0-9a-f]{6}$/i.test(e.cor), "a cor vai como #RRGGBB: " + e.cor);
    }
    // girar o celular: o SystemBars repinta a janela; o app pinta de novo
    await p.avaliar(() => { window.__nativo.ordem.push("barras:repintou"); dispatchEvent(new Event("resize")); });
    await esperarCor("depois de girar o celular");
    // WebView nova: continua pintando (não atrapalha: a página passa por trás das barras)
    await p.injetar(ua("Chrome/140.0.7339.51")); await p.recarregar();
    await esperarCor("numa WebView 140");
  } },
  "Android: o plugin pinta a janela atrás das barras só com cor válida (#RRGGBB), sem derrubar o app": async () => {
    const j = readFileSync(join(RAIZ, "android-plugin", "CaixinhasPlugin.java"), "utf8");
    const m = j.match(/public void corDaJanela\(PluginCall call\) \{[\s\S]*?\n    \}/);
    certo(m, "existe o método corDaJanela");
    certo(/\^#\[0-9A-Fa-f\]\{6\}\$/.test(m[0]), "confere o formato da cor");
    certo(/getDecorView\(\)\.setBackgroundColor\(Color\.parseColor\(cor\)\)/.test(m[0]), "pinta o fundo da janela");
    certo(/runOnUiThread/.test(m[0]) && /catch \(Exception/.test(m[0]), "na linha da tela, sem derrubar o app");
    certo(/^import android\.graphics\.Color;/m.test(j), "importa Color");
    certo(/@PluginMethod\s+public void corDaJanela/.test(j), "é um método do plugin");
  },
  "Fundo de reserva sem color-mix na folha de lançar e no aviso": async (p) => {
    // com var() dentro, o color-mix é aceito ao ler o CSS e só cai ao calcular: o fundo vira transparente, não a declaração
    // anterior. A reserva precisa estar num @supports que nega o color-mix.
    const r = await p.avaliar(() => {
      const achou = {};
      for (const f of document.styleSheets) for (const bloco of f.cssRules) {
        if (!(bloco instanceof CSSSupportsRule) || !/^not\b/.test(bloco.conditionText.trim()) || !bloco.conditionText.includes("color-mix")) continue;
        for (const regra of bloco.cssRules) {
          if (!regra.style || (regra.selectorText !== ".folha-caixa" && regra.selectorText !== ".toast")) continue;
          const v = regra.style.getPropertyValue("background") || regra.style.getPropertyValue("background-color");
          if (v && !v.includes("color-mix")) achou[regra.selectorText] = v.trim();
        }
      }
      return achou;
    });
    igual(r[".folha-caixa"], "var(--surface)", "fundo simples da folha de lançar");
    igual(r[".toast"], "var(--surface2)", "fundo simples do aviso");
  },
  "Gastos fixos: a linha mostra o dia, a caixinha e a forma separados": async (p) => {
    await semearContas(p); await p.recarregar();
    const sub = await p.avaliar(() => { const i = [...document.querySelectorAll("#fixosLista .item")].find((x) => x.textContent.includes("Internet")); return i ? i.querySelector(".sub").textContent : null; });
    certo(/^todo dia \d+ · Contas · Pix$/.test(sub || ""), "texto da linha do fixo: " + JSON.stringify(sub));
  },
  "Android: o botão de apoio pelo GitHub não aparece no app": { nativo: true, fn: async (p) => {
    await comExemplo(p);
    // links de apoio (a tela Apoie e o GitHub Sponsors) que aparecem na tela
    const apoioVisivel = () => p.avaliar(() => [...document.querySelectorAll('a[href="#apoie"], a[href*="github.com/sponsors"]')].filter((a) => { const r = a.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length);
    const textoDe = (sel) => p.avaliar((q) => document.querySelector(q).parentElement.innerText.replace(/\s+/g, " ").trim(), sel);
    igual(await apoioVisivel(), 0, "no Início do app não há link de apoio");
    igual(await textoDe('#v-inicio a[href="#ajustes"]'), "Temas e ajustes", "o rodapé do Início fica só com os ajustes, sem separador sobrando");
    await p.aba("ajustes");
    igual(await p.avaliar(() => document.querySelector('#ajMenu [data-parte="sobre"] small').innerText.trim()), "Versão e privacidade", "a lista dos Ajustes não promete apoio no app");
    await p.aba("ajustes/sobre");
    igual(await apoioVisivel(), 0, "no Sobre do app não há link de apoio");
    igual(await textoDe('[data-parte="sobre"] a[href="privacy.html"]'), "Política de privacidade", "o Sobre fica só com a política, sem separador sobrando");
    await p.aba("apoie");
    igual(await p.abaAtual(), "inicio", "a tela Apoie não abre dentro do app");
    igual(await apoioVisivel(), 0, "nenhum botão Apoiar no GitHub no app");
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })), tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) {
        await p.tamanho(w, h); await p.recarregar(); await p.aba("ajustes/sobre");
        await p.print(`28-sobre-android-${tema}-${w}`);
        await p.aba("inicio"); await p.avaliar(() => window.scrollTo(0, document.body.scrollHeight)); await p.espera(150);
        await p.print(`28-inicio-fim-android-${tema}-${w}`);
      }
    }
  } },
  "No site nada de widget": async (p) => {
    // um Capacitor que não é o app (isNativePlatform falso): o site não pode chamar o widget nem abrir a folha pelo endereço
    await p.injetar(`(${() => {
      window.__site = { widget: 0 };
      window.Capacitor = { isNativePlatform: () => false, Plugins: {
        Caixinhas: { widget: async () => { window.__site.widget++; } },
        App: { getLaunchUrl: async () => ({ url: "caixinhas://lancar" }), addListener: (ev, fn) => { if (ev === "appUrlOpen") setTimeout(() => fn({ url: "caixinhas://lancar" }), 0); return Promise.resolve({ remove() {} }); } },
      } };
    }})()`);
    await p.avaliar(() => { location.href = "/index.html?site=" + Date.now(); }).catch(() => {}); await p.espera(1000);
    await comExemplo(p);
    igual(await p.avaliar(() => !document.querySelector("#folhaGasto").hidden), false, "no site o endereço do widget não abre a folha");
    await lancar(p, 5, "Pão"); await p.espera(300);
    igual(await p.avaliar(() => window.__site.widget), 0, "no site nada é mandado ao widget");
    // o apoio pelo GitHub continua no site
    certo(await p.visivel('#v-inicio a[href="#apoie"]'), "no site o Início tem o link Apoie o projeto");
    await p.aba("ajustes/sobre");
    certo(await p.visivel('[data-parte="sobre"] a[href="#apoie"]'), "no site o Sobre tem o link Apoie o projeto");
    await p.aba("apoie");
    igual(await p.abaAtual(), "apoie", "no site a tela Apoie abre");
    certo(await p.visivel('#v-apoie a[href*="github.com/sponsors"]'), "no site aparece o botão Apoiar no GitHub");
  },
  "Android: o script monta tela de ponta a ponta, widget, ícone e sufixo de teste no projeto gerado": async () => {
    const cfg = JSON.parse(readFileSync(join(RAIZ, "capacitor.config.json"), "utf8"));
    // barras do sistema como no Player 1.26.6 (conferido no celular do Jo-ah): recuo pelo Android, EdgeToEdge depois do super.onCreate
    igual(cfg.plugins.SystemBars.insetsHandling, "native", "barras do sistema pelo Android, como no Player 1.26.6");
    igual(cfg.plugins.LocalNotifications.smallIcon, "ic_notif", "ícone próprio da notificação");
    const rodar = (pasta, loja) => spawnSync(process.execPath, [join(RAIZ, "scripts", "plugin-android.mjs")], { cwd: pasta, encoding: "utf8", env: Object.assign({}, process.env, { CX_LOJA: loja ? "1" : "", CX_COM_INTERNET: "" }) });
    // projeto que o script não sabe ajustar: tem de parar com erro, não seguir em silêncio
    {
      const pasta = await mkdtemp(join(tmpdir(), "caixinhas-android-"));
      try {
        const proj = await projetoAndroidFalso(pasta), nomes = join(proj, "src/main/res/values/strings.xml");
        await writeFile(nomes, readFileSync(nomes, "utf8").replace('<string name="app_name">', '<string name="app_name" translatable="false">'));
        const r = rodar(pasta, false);
        certo(r.status !== 0 && /teste/.test(r.stderr || ""), "sem conseguir pôr o (teste) no nome, o script devia falhar: " + r.status + " " + (r.stderr || "").trim());
      } finally { await rm(pasta, { recursive: true, force: true }); }
    }
    // manifesto que já tem outro tools:node="remove": a retirada da INTERNET entra mesmo assim
    {
      const pasta = await mkdtemp(join(tmpdir(), "caixinhas-android-"));
      try {
        const proj = await projetoAndroidFalso(pasta), arq = join(proj, "src/main/AndroidManifest.xml");
        await writeFile(arq, readFileSync(arq, "utf8").replace("<manifest ", '<manifest xmlns:tools="http://schemas.android.com/tools" ').replace("</application>", '    <meta-data android:name="outra.coisa" tools:node="remove" />\n    </application>'));
        igual(rodar(pasta, false).status, 0, "o script terminou bem");
        certo(/<uses-permission android:name="android\.permission\.INTERNET" tools:node="remove" \/>/.test(readFileSync(arq, "utf8")), "a retirada da INTERNET entra mesmo com outro tools:node=\"remove\" no manifesto");
      } finally { await rm(pasta, { recursive: true, force: true }); }
    }
    for (const loja of [false, true]) {
      const pasta = await mkdtemp(join(tmpdir(), "caixinhas-android-"));
      try {
        const proj = await projetoAndroidFalso(pasta);
        const r = rodar(pasta, loja);
        igual(r.status, 0, "o script terminou bem (" + (r.stderr || "").trim() + ")");
        const ler = (f) => readFileSync(join(proj, f), "utf8");
        const java = "src/main/java/com/joah/caixinhas/";
        // MainActivity: plugin registrado antes de o Capacitor iniciar; de ponta a ponta só DEPOIS do super.onCreate
        // (antes, a janela nasce com o tema da abertura e a imagem dela vira uma faixa no topo: o defeito visto no Player 1.26.5)
        const main = ler(java + "MainActivity.java");
        certo(main.startsWith("package com.joah.caixinhas;"), "MainActivity com o pacote do app");
        certo(main.includes("import androidx.activity.EdgeToEdge;"), "MainActivity importa o EdgeToEdge");
        const iP = main.indexOf("registerPlugin(CaixinhasPlugin.class);"), iS = main.indexOf("super.onCreate(savedInstanceState);"), iE = main.indexOf("EdgeToEdge.enable(this);");
        certo(iP > 0 && iP < iS, "plugin registrado antes do super.onCreate");
        certo(iE > iS && iS > 0, "EdgeToEdge.enable(this) só depois do super.onCreate (antes, a abertura vira uma faixa no topo)");
        certo(main.includes("FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY") && main.indexOf("setData(null)") < iS, "o endereço do widget sai antes do super.onCreate quando a tela é recriada");
        for (const f of ["CaixinhasPlugin.java", "LancarWidget.java"]) {
          const t = ler(java + f);
          certo(t.startsWith("package com.joah.caixinhas;") && !t.includes("package PACOTE"), f + " copiado com o pacote do app");
        }
        // manifesto: o widget registrado dentro do <application>, sem internet e sem permissão nova
        const xml = ler("src/main/AndroidManifest.xml");
        const rec = (xml.match(/<receiver[^>]*android:name="\.LancarWidget"[\s\S]*?<\/receiver>/) || [""])[0];
        certo(rec, "receiver do widget no manifesto");
        certo(/android:exported="false"/.test(rec) && rec.includes('"android.appwidget.action.APPWIDGET_UPDATE"') && rec.includes('android:name="android.appwidget.provider"') && rec.includes('android:resource="@xml/widget_lancar"'), "receiver do widget completo: " + rec);
        certo(xml.indexOf(rec) > xml.indexOf("<application") && xml.indexOf(rec) < xml.indexOf("</application>"), "o receiver fica dentro do <application>");
        const perms = xml.match(/<uses-permission[^>]*>/g) || [];
        // só retiradas: internet e os alarmes exatos (a biblioteca de notificações põe o SCHEDULE_EXACT_ALARM; sem ele, ela usa o alarme comum)
        const retirar = ["android.permission.INTERNET", "android.permission.SCHEDULE_EXACT_ALARM", "android.permission.USE_EXACT_ALARM"];
        certo(perms.length === retirar.length && perms.every((p) => p.includes('tools:node="remove"')), "nenhuma permissão nova, só retiradas: " + perms.join(" "));
        for (const nome of retirar) certo(perms.some((p) => p.includes(`android:name="${nome}"`)), "sai do manifesto: " + nome);
        // recursos copiados, e tudo o que eles e o Java citam existe (o PC não compila: aqui se pega o nome errado)
        const res = join(proj, "src/main/res");
        for (const f of ["layout/widget_lancar.xml", "xml/widget_lancar.xml", "drawable/ic_notif.xml"]) certo(existsSync(join(res, f)), "recurso copiado: " + f);
        const nomesDe = (tipo) => { const d = join(res, tipo); return existsSync(d) ? readdirSync(d).map((f) => f.replace(/\.xml$/, "")) : []; };
        const valores = readdirSync(join(res, "values")).map((f) => readFileSync(join(res, "values", f), "utf8")).join("\n");
        const existe = (tipo, nome) => tipo === "string" || tipo === "color" || tipo === "dimen" ? new RegExp(`<${tipo} name="${nome}"`).test(valores) : nomesDe(tipo).includes(nome);
        const meus = ["layout/widget_lancar.xml", "xml/widget_lancar.xml"].concat(readdirSync(join(RAIZ, "android-assets", "res", "drawable")).map((f) => "drawable/" + f)).map((f) => readFileSync(join(res, f), "utf8")).join("\n") + rec;
        for (const [, tipo, nome] of meus.matchAll(/@(drawable|layout|xml|string|color|dimen)\/(\w+)/g)) certo(existe(tipo, nome), `@${tipo}/${nome} citado mas não existe`);
        const ids = [...ler("src/main/res/layout/widget_lancar.xml").matchAll(/android:id="@\+id\/(\w+)"/g)].map((m) => m[1]);
        const widget = ler(java + "LancarWidget.java");
        for (const [, tipo, nome] of widget.matchAll(/\bR\.(id|layout|drawable|string)\.(\w+)/g)) certo(tipo === "id" ? ids.includes(nome) : existe(tipo, nome), `R.${tipo}.${nome} citado no Java mas não existe`);
        // APK de teste ao lado do da loja: sufixo no identificador e "(teste)" no nome; o da loja fica como está
        const gradle = ler("build.gradle"), nomes = ler("src/main/res/values/strings.xml");
        if (loja) {
          certo(!gradle.includes("applicationIdSuffix"), "o pacote da loja não ganha sufixo");
          certo(nomes.includes('<string name="app_name">Orolon Caixinhas</string>') && !nomes.includes("(teste)"), "o pacote da loja mantém o nome");
        } else {
          certo(/defaultConfig\s*\{[^}]*applicationIdSuffix "\.teste"/.test(gradle), "o APK de teste ganha o sufixo .teste: " + gradle.slice(0, 600));
          certo(nomes.includes('<string name="app_name">Orolon Caixinhas (teste)</string>') && nomes.includes('<string name="title_activity_main">Orolon Caixinhas (teste)</string>'), "o APK de teste se chama Orolon Caixinhas (teste)");
        }
      } finally { await rm(pasta, { recursive: true, force: true }); }
    }
  },
  "PC: barra lateral no lugar da barra de baixo": async (p) => {
    await comExemplo(p);
    await p.tamanho(1280, 800); await p.recarregar();
    certo(await p.visivel("#lado"), "a barra lateral não apareceu em 1280");
    certo(!(await p.visivel(".tabs")), "a barra de baixo devia sumir em 1280");
    igual(await p.avaliar(() => [...document.querySelectorAll("#lado a[data-tab]")].map((a) => a.dataset.tab).join(",")), "inicio,mes,graficos,cartao,metas,calc,ajustes", "entradas da barra lateral");
    certo(await p.visivel('#lado #ladoLancar[data-act="gasto-novo"]'), "o + Lançar da barra lateral não apareceu");
    const atual = () => p.avaliar(() => [...document.querySelectorAll('#lado a[aria-current="page"]')].map((a) => a.dataset.tab).join(","));
    igual(await atual(), "inicio", "Início marcado na barra lateral");
    // no PC o Tab passa pela barra lateral antes do conteúdo
    certo(await p.avaliar(() => !!(document.querySelector("#lado").compareDocumentPosition(document.querySelector(".wrap")) & Node.DOCUMENT_POSITION_FOLLOWING)), "a barra lateral devia vir antes do conteúdo no HTML (ordem do Tab)");
    // o conteúdo começa depois da barra, sem ficar por baixo dela
    const m = await p.avaliar(() => ({ lado: document.querySelector("#lado").getBoundingClientRect().right, cont: document.querySelector("#v-inicio").getBoundingClientRect().left }));
    certo(m.cont >= m.lado, `o conteúdo começa em ${m.cont}px, embaixo da barra lateral (que vai até ${m.lado}px)`);
    await p.clicar('#lado a[data-tab="graficos"]');
    igual(await p.abaAtual(), "graficos", "Gráficos pela barra lateral");
    igual(await atual(), "graficos", "Gráficos marcado na barra lateral");
    await p.clicar('#lado a[data-tab="calc"]');
    igual(await p.abaAtual(), "calc", "Calculadoras pela barra lateral");
    igual(await atual(), "calc", "Calculadoras marcadas na barra lateral");
    igual(await p.avaliar(() => document.querySelector('.tabs a[aria-current="page"]')?.dataset.tab), "inicio", "na barra de baixo as Calculadoras continuam acendendo o Início");
    await p.aba("ajustes/pin");
    igual(await atual(), "ajustes", "Ajustes marcado na barra lateral, também numa parte");
    await p.aba("guia");
    igual(await atual(), "inicio", "o Como usar acende o Início");
    await p.clicar("#ladoLancar");
    certo(await p.visivel("#folhaGasto"), "o + Lançar da barra lateral devia abrir a folha");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    await p.tamanho(360, 780); await p.espera(150);
    certo(!(await p.visivel("#lado")), "a barra lateral devia sumir no celular");
    certo(await p.visivel(".tabs"), "a barra de baixo devia voltar no celular");
  },
  "PC: Início em duas colunas, sem passar da largura": async (p) => {
    await comExemplo(p);
    // no celular a ordem continua a de uma coluna: arco, caixinhas, próximas contas e, no fim, a linha de links
    const tops = () => p.avaliar(() => Object.fromEntries(["inResumo", "inCx", "inProx", "inLinks"].map((id) => [id, Math.round(document.getElementById(id).getBoundingClientRect().top)])));
    const t360 = await tops();
    certo(t360.inProx > 0, "com o exemplo (tem fatura) a linha das próximas contas aparece: " + JSON.stringify(t360));
    certo(t360.inResumo < t360.inCx && t360.inCx < t360.inProx && t360.inProx < t360.inLinks, "ordem do Início no celular: " + JSON.stringify(t360));
    // a ordem de leitura (Tab, TalkBack) é a mesma que se vê: no celular, uma coluna; no PC, a coluna da esquerda e depois a da direita
    const ordemHTML = () => p.avaliar(() => {
      const els = ["inResumo", "inArrumar", "inCx", "inProx", "inLinks"].map((id) => document.getElementById(id));
      return els.slice().sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map((e) => e.id).join(",");
    });
    igual(await ordemHTML(), "inResumo,inArrumar,inCx,inProx,inLinks", "ordem de leitura do Início no celular");
    await p.tamanho(1280, 800); await p.recarregar();
    igual(await ordemHTML(), "inResumo,inProx,inArrumar,inCx,inLinks", "ordem de leitura do Início no PC (esquerda, depois direita)");
    certo(await p.avaliar(() => !!document.querySelector("#v-inicio .n-cols")), "o Início devia ter o contêiner de colunas .n-cols");
    const r = await p.avaliar(() => { const a = document.querySelector("#arco").getBoundingClientRect(), c = document.querySelector("#inCx").getBoundingClientRect(); return { aL: a.left, aT: a.top, cL: c.left, cT: c.top }; });
    certo(r.cL - r.aL > 200, "o arco e as caixinhas deviam ficar lado a lado: " + JSON.stringify(r));
    certo(Math.abs(r.aT - r.cT) < 80, "o arco e as caixinhas deviam começar na mesma altura: " + JSON.stringify(r));
    // coluna esquerda: arco e próximas contas; direita: arrumar e caixinhas (ritmo, metas e últimos gastos ficam em Gráficos, Metas e Mês)
    const col = await p.avaliar(() => Object.fromEntries(["inResumo", "inProx", "inArrumar", "inCx"].map((id) => { const e = document.getElementById(id); return [id, e ? e.parentElement.dataset.col || "" : "falta"]; })));
    igual(JSON.stringify(col), JSON.stringify({ inResumo: "esq", inProx: "esq", inArrumar: "dir", inCx: "dir" }), "colunas do Início");
    // no PC as caixinhas ficam em grade, sem rolar de lado
    const g = await p.avaliar(() => { const b = [...document.querySelectorAll("#inCx .n-bloco")].map((x) => x.getBoundingClientRect()); const f = document.querySelector("#inCx .n-blocos"); return { linhas: new Set(b.map((x) => Math.round(x.top))).size, rola: f.scrollWidth > f.clientWidth + 1 }; });
    certo(g.linhas >= 2 && !g.rola, "as caixinhas deviam ficar em grade no PC: " + JSON.stringify(g));
    for (const [w, h] of [[900, 700], [1280, 800], [1920, 1080]]) {
      await p.tamanho(w, h); await p.recarregar();
      const s = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth, wrap: document.querySelector(".wrap").getBoundingClientRect().width }));
      certo(s.sobra <= 0, `o Início passa ${s.sobra}px da largura em ${w}px`);
      certo(s.wrap <= 1100.5, `o conteúdo devia ir até 1100px e tem ${s.wrap}px em ${w}px`);
      await p.print(`21-inicio-pc-${w}`);
    }
  },
  "Atalhos: N lança, / busca, números trocam de aba": async (p) => {
    await comExemplo(p);
    await p.tamanho(1280, 800); await p.recarregar();
    await p.aba("ajustes/sobre");
    const linha = await p.texto("#atalhosTec");
    certo(await p.visivel("#atalhosTec") && /Atalhos de teclado/.test(linha) && /\bN\b/.test(linha) && /Esc/.test(linha) && /1/.test(linha) && /5/.test(linha), "Ajustes › Sobre lista os atalhos: " + linha);
    await p.aba("inicio");
    igual(await tecla(p, "n"), false, "o N devia ser tratado pelo app");
    certo(await p.visivel("#folhaGasto"), "N devia abrir a folha de lançar");
    igual(await p.avaliar(() => document.querySelector("#gHead").textContent), "Lançar gasto", "a folha abre para um gasto novo");
    await p.espera(100);
    await tecla(p, "Escape"); await p.espera(150);
    certo(!(await p.visivel("#folhaGasto")), "Esc devia fechar a folha");
    igual(await p.abaAtual(), "inicio", "fechar a folha não troca de aba");
    igual(await tecla(p, "/"), false, "a barra não devia ser digitada no campo");
    igual(await p.abaAtual(), "mes", "/ leva ao Mês");
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "fBusca", "/ põe o foco na busca");
    igual(await p.avaliar(() => document.querySelector("#fBusca").value), "", "a busca começa vazia");
    await p.avaliar(() => document.activeElement.blur());
    for (const [k, aba] of [["3", "graficos"], ["4", "cartao"], ["5", "metas"], ["2", "mes"], ["1", "inicio"]]) {
      await tecla(p, k);
      igual(await p.abaAtual(), aba, `a tecla ${k}`);
    }
    await tecla(p, "4"); await tecla(p, "5");
    await tecla(p, "Escape"); await p.espera(350);
    igual(await p.abaAtual(), "cartao", "Esc fora da folha volta um passo");
    await tecla(p, "N");
    certo(await p.visivel("#folhaGasto"), "N maiúsculo (Caps Lock) também lança");
  },
  "Atalhos não disparam na hora errada": async (p) => {
    await comExemplo(p);
    await p.tamanho(1280, 800); await p.recarregar();
    // digitando num campo: a tecla é do campo
    await p.clicar("#ladoLancar"); await p.espera(100);
    await p.avaliar(() => document.querySelector("#gDesc").focus());
    igual(await tecla(p, "n"), true, "o n digitado em O que foi não pode ser engolido");
    igual(await tecla(p, "2"), true, "o 2 digitado em O que foi não pode ser engolido");
    igual(await tecla(p, "/"), true, "a / digitada em O que foi não pode ser engolida");
    certo(await p.visivel("#folhaGasto"), "a folha devia continuar aberta");
    igual(await p.abaAtual(), "inicio", "digitar num campo não troca de aba");
    // com a folha aberta e o foco fora dos campos: só o Esc age
    await p.avaliar(() => document.activeElement.blur());
    await tecla(p, "2"); await tecla(p, "/");
    igual(await p.abaAtual(), "inicio", "com a folha aberta os números não trocam de aba");
    await tecla(p, "Escape"); await p.espera(150);
    certo(!(await p.visivel("#folhaGasto")), "Esc fecha a folha");
    // dentro da folha, Esc com o foco num campo continua fechando a folha
    await p.clicar("#ladoLancar"); await p.espera(100);
    await p.avaliar(() => document.querySelector("#gDesc").focus());
    await tecla(p, "Escape"); await p.espera(150);
    certo(!(await p.visivel("#folhaGasto")), "Esc com o foco em O que foi fecha a folha");
    igual(await p.abaAtual(), "inicio", "fechar a folha pelo Esc não troca de aba");
    // Ctrl, Alt e Meta: são do navegador (Ctrl+N abre janela, Alt+1 troca de aba do navegador)
    for (const mod of ["ctrlKey", "altKey", "metaKey"]) {
      igual(await tecla(p, "n", { [mod]: true }), true, `${mod}+N não devia ser engolido`);
      await tecla(p, "2", { [mod]: true });
    }
    certo(!(await p.visivel("#folhaGasto")), "Ctrl/Alt/Meta+N não devia abrir a folha");
    igual(await p.abaAtual(), "inicio", "Ctrl/Alt/Meta+2 não devia trocar de aba");
    // outros campos: busca, lista de escolha, texto editável
    await p.aba("mes"); await mesAbaT(p, "lanc"); // 2.4: a busca mora em Lançamentos
    await p.avaliar(() => document.querySelector("#fBusca").focus());
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "fBusca", "o foco na busca");
    await tecla(p, "1"); await tecla(p, "n");
    igual(await p.abaAtual(), "mes", "digitar na busca não troca de aba");
    certo(!(await p.visivel("#folhaGasto")), "digitar n na busca não abre a folha");
    // Esc num campo fora da folha só tira o foco; o segundo Esc volta um passo
    await tecla(p, "Escape"); await p.espera(350);
    igual(await p.abaAtual(), "mes", "Esc na busca não sai do Mês");
    certo(await p.avaliar(() => document.activeElement !== document.querySelector("#fBusca")), "Esc na busca devia tirar o foco do campo");
    await tecla(p, "Escape"); await p.espera(350);
    igual(await p.abaAtual(), "inicio", "o segundo Esc volta um passo");
    await p.aba("mes"); await mesAbaT(p, "lanc"); await p.clicar("#fFiltros"); // 2.4: Caixinha e "todos os meses" ficam em Lançamentos › Filtros
    certo(await p.visivel("#fCx") && await p.visivel("#fTodos"), "os filtros à vista");
    await p.avaliar(() => document.querySelector("#fBusca").focus());
    await p.avaliar(() => document.querySelector("#fCx").focus());
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "fCx", "o foco na lista de escolha");
    await tecla(p, "3");
    igual(await p.abaAtual(), "mes", "uma tecla numa lista de escolha não troca de aba");
    // caixa de marcar não é campo de texto: com o foco nela os atalhos continuam valendo
    await p.avaliar(() => document.querySelector("#fTodos").focus());
    igual(await tecla(p, "3"), false, "com o foco numa caixa de marcar, o 3 é atalho");
    igual(await p.abaAtual(), "graficos", "com o foco numa caixa de marcar, o 3 vai aos Gráficos");
    await p.aba("mes");
    await p.avaliar(() => { const d = document.createElement("div"); d.id = "editavel"; d.contentEditable = "true"; d.textContent = "x"; document.querySelector("#v-mes").append(d); d.focus(); });
    await tecla(p, "1"); await tecla(p, "n");
    igual(await p.abaAtual(), "mes", "digitar num texto editável não troca de aba");
    certo(!(await p.visivel("#folhaGasto")), "digitar num texto editável não abre a folha");
    await p.avaliar(() => { document.querySelector("#editavel").remove(); document.activeElement.blur(); });
    // com o PIN na frente: nada passa por trás da trava
    await p.aba("ajustes");
    await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]');
    await p.espera(200);
    await p.clicar('[data-pin="agora"]');
    certo(await p.avaliar(() => document.documentElement.hasAttribute("data-trava")), "o app devia estar travado");
    await p.avaliar(() => document.activeElement && document.activeElement.blur());
    // os números antes do N (com a folha aberta eles já seriam barrados por ela); a folha é conferida pelo atributo,
    // porque atrás da trava ela fica invisível mesmo aberta
    await tecla(p, "1"); await tecla(p, "/");
    igual(await p.abaAtual(), "ajustes", "com o PIN travado os atalhos não trocam de aba");
    await tecla(p, "n");
    igual(await p.avaliar(() => document.querySelector("#folhaGasto").hidden), true, "com o PIN travado o N não abre a folha");
  },
  "Barra lateral aguenta nome comprido e 700–900 px usa a barra de baixo": async (p) => {
    // 12 caixinhas, uma com nome de 30 letras
    await p.avaliar(() => {
      const cores = ["#9C9BF5", "#E3C98A", "#C9A6F5", "#8FD3B4", "#F2A48A", "#8FB8F5"];
      const caixinhas = Array.from({ length: 12 }, (_, i) => ({ id: "c" + i, nome: i === 2 ? "Supermercado, padaria e feiras" : "Caixinha " + (i + 1), cor: cores[i % cores.length] }));
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas, limitesPadrao: Object.fromEntries(caixinhas.map((c) => [c.id, 100])) }));
    });
    for (const [w, h] of [[900, 480], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar();
      // fonte mais larga (como a do Linux): nenhum texto da barra lateral pode estourar
      await p.avaliar(() => { const s = document.createElement("style"); s.textContent = "#lado{letter-spacing:.08em}"; document.head.append(s); });
      const m = await p.avaliar(() => {
        const lado = document.querySelector("#lado"), r = lado.getBoundingClientRect();
        const estoura = [...lado.querySelectorAll("a, button, .n-lado-marca")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim());
        const aj = lado.querySelector('a[data-tab="ajustes"]').getBoundingClientRect();
        const rola = lado.scrollHeight > lado.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(lado).overflowY);
        const blocos = [...document.querySelectorAll("#inCx .n-bloco[data-cx]")].filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.dataset.cx);
        return { estoura: estoura.join(" | "), ajAlcanca: aj.bottom <= innerHeight + 0.5 || rola, sobra: document.documentElement.scrollWidth - innerWidth, blocos: blocos.join(","), cont: document.querySelector("#v-inicio").getBoundingClientRect().left, ladoDir: r.right };
      });
      igual(m.estoura, "", `texto estourando na barra lateral em ${w}px`);
      certo(m.ajAlcanca, `em ${w}x${h} o Ajustes da barra lateral fica fora de alcance`);
      certo(m.sobra <= 0, `o Início passa ${m.sobra}px da largura em ${w}px`);
      igual(m.blocos, "", `blocos estourando em ${w}px`);
      certo(m.cont >= m.ladoDir, `em ${w}px o conteúdo entra embaixo da barra lateral`);
      certo((await p.texto('#inCx .n-bloco[data-cx="c2"]')).includes("Supermercado"), "o nome comprido aparece no bloco");
      await p.print(`21-lado-nome-comprido-${w}`);
    }
    // entre 700 e 900 px e celular deitado: barra de baixo, sem barra lateral
    for (const [w, h] of [[899, 700], [768, 1024], [844, 390]]) {
      await p.tamanho(w, h); await p.recarregar();
      certo(!(await p.visivel("#lado")), `em ${w}x${h} a barra lateral não devia aparecer`);
      certo(await p.visivel(".tabs"), `em ${w}x${h} a barra de baixo devia aparecer`);
      const sobra = await p.avaliar(() => document.documentElement.scrollWidth - innerWidth);
      certo(sobra <= 0, `o Início passa ${sobra}px da largura em ${w}x${h}`);
    }
  },
  "Primeira abertura: atalhos de teclado não tiram do passo a passo": async (p) => {
    await p.tamanho(1280, 800); await p.recarregar();
    certo(await p.visivel("#inOnb .onb"), "o passo a passo devia aparecer");
    await p.avaliar(() => document.activeElement && document.activeElement.blur());
    for (const k of ["2", "5", "/"]) await tecla(p, k);
    igual(await p.abaAtual(), "inicio", "com o passo a passo na tela, os números e a / não trocam de aba");
    await tecla(p, "n");
    igual(await p.avaliar(() => document.querySelector("#folhaGasto").hidden), true, "com o passo a passo na tela, o N não abre a folha (as caixinhas ainda não foram escolhidas)");
    certo(await p.visivel("#inOnb .onb"), "o passo a passo continua");
    // os botões de sempre continuam: quem toca no + lança como antes
    await p.clicar("#ladoLancar");
    certo(await p.visivel("#folhaGasto"), "o + Lançar continua abrindo a folha");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    await p.clicar('[data-act="onb-skip"]');
    await tecla(p, "2");
    igual(await p.abaAtual(), "mes", "depois do passo a passo os atalhos voltam");
  },
  "Celular deitado: a barra não cobre o arco nem o conteúdo": async (p) => {
    await comExemplo(p);
    // 2.3: os selos (n-chips) saíram do resumo; a última linha dele é a do total e do por dia (.dia), que entra no lugar; o último item do Início é a linha de links
    const cruza = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    for (const [w, h] of [[844, 390], [640, 360]]) {
      await p.tamanho(w, h); await p.recarregar();
      const m = await p.avaliar(() => {
        const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; };
        const itens = [...document.querySelectorAll(".tabs nav > *")].map((e) => e.getBoundingClientRect()).map((b) => ({ top: b.top, bottom: b.bottom }));
        return { barra: r(".tabs"), chips: r("#inResumo .dia"), links: r("#inLinks"), arco: r("#arco"), wrap: document.querySelector(".wrap").getBoundingClientRect().right - parseFloat(getComputedStyle(document.querySelector(".wrap")).paddingRight), itens, alto: innerHeight };
      });
      certo(!cruza(m.barra, m.chips) && !cruza(m.barra, m.arco), `em ${w}x${h} a barra cobre o arco ou as etiquetas: ` + JSON.stringify(m));
      certo(m.wrap <= m.barra.left + 0.5 || m.wrap <= 0 || m.barra.top >= m.chips.bottom, `em ${w}x${h} o conteúdo passa por baixo da barra: ` + JSON.stringify(m));
      certo(!cruza(m.barra, m.links) || m.wrap <= m.barra.left + 0.5, `em ${w}x${h} a barra cobre a linha de links (último item do Início): ` + JSON.stringify(m));
      certo(m.itens.every((i) => i.top >= 0 && i.bottom <= m.alto), `em ${w}x${h} algum botão da barra sai da tela: ` + JSON.stringify(m.itens));
      // as abas continuam funcionando
      await p.clicar('.tabs a[data-tab="mes"]');
      igual(await p.abaAtual(), "mes", "a barra leva ao Mês no celular deitado");
      await p.aba("inicio");
      await p.print(`21-celular-deitado-${w}`);
    }
  },
  "Aviso no celular deitado não passa por baixo do trilho": async (p) => {
    await comExemplo(p);
    for (const [w, h] of [[640, 360], [844, 390]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("ajustes/aparencia");
      // um aviso bem comprido: o erro de um arquivo com outro formato repete o nome do formato
      await p.clicar('[data-tm="colar"]');
      await p.digitar("#temaCola", JSON.stringify({ formato: "um-formato-de-tema-com-um-nome-muito-comprido-que-nao-acaba-mais-nunca", nome: "x" }));
      await p.clicar('[data-tm="importar"]');
      const m = await p.avaliar(() => { const r = (q) => { const b = document.querySelector(q).getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom }; }; return { aviso: r("#toast"), trilho: r(".tabs"), largura: innerWidth }; });
      certo(m.aviso.right - m.aviso.left > 300, `o aviso devia ser comprido em ${w}x${h}: ` + JSON.stringify(m.aviso));
      certo(m.aviso.left >= 0 && m.aviso.right <= m.trilho.left - 4, `em ${w}x${h} o aviso passa por baixo do trilho ou sai da tela: ` + JSON.stringify(m));
      await p.print(`21-aviso-deitado-${w}`);
    }
  },
  "Calculadoras em pé no PC: setas para cima e para baixo": async (p) => {
    await comExemplo(p);
    const estado = () => p.avaliar(() => ({ ori: document.querySelector(".calc-tabs").getAttribute("aria-orientation"), sel: document.querySelector('.calc-tabs [aria-selected="true"]').dataset.calc, foco: document.activeElement.dataset.calc, vis: !document.querySelector("#c-" + document.querySelector('.calc-tabs [aria-selected="true"]').dataset.calc).hidden }));
    const focar = () => p.avaliar(() => document.querySelector('.calc-tabs [aria-selected="true"]').focus());
    await p.tamanho(1280, 800); await p.recarregar(); await p.aba("calc"); await focar();
    igual((await estado()).ori, "vertical", "no PC a lista das calculadoras está em pé");
    await tecla(p, "ArrowDown"); await p.espera(80);
    igual(JSON.stringify(await estado()), JSON.stringify({ ori: "vertical", sel: "not", foco: "not", vis: true }), "seta para baixo vai à próxima calculadora");
    await tecla(p, "ArrowUp"); await p.espera(80);
    igual((await estado()).sel + (await estado()).foco, "liqliq", "seta para cima volta");
    await tecla(p, "End"); await p.espera(80);
    igual((await estado()).sel, "pmt", "End vai à última");
    await p.tamanho(360, 780); await p.recarregar(); await p.aba("calc"); await focar();
    igual((await estado()).ori, "horizontal", "no celular a lista das calculadoras está deitada");
    await tecla(p, "ArrowRight"); await p.espera(80);
    igual((await estado()).sel + (await estado()).foco, "notnot", "no celular a seta para a direita vai à próxima");
    await tecla(p, "ArrowLeft"); await p.espera(80);
    igual((await estado()).sel, "liq", "e para a esquerda volta");
  },
  "Mês: tocar no lançamento abre a edição, e apagar fica dentro dela": async (p) => {
    await comExemplo(p); await p.aba("mes"); await mesAbaT(p, "lanc"); // 2.4: a lista mora em Lançamentos
    certo(await p.visivel("#mesLista"), "a lista à vista");
    const linhas = await p.avaliar(() => [...document.querySelectorAll('#mesLista .n-lanc[data-act="ed-gasto"]')].map((b) => ({ tag: b.tagName, act: b.dataset.act, ex: !!b.querySelector(".ex"), foco: b.tabIndex })));
    certo(linhas.length === 5, "cinco lançamentos na lista do exemplo: " + linhas.length);
    certo(linhas.every((l) => l.tag === "BUTTON" && l.act === "ed-gasto" && l.foco >= 0), "cada linha é um botão que abre a edição: " + JSON.stringify(linhas[0]));
    certo(linhas.every((l) => l.ex), "a etiqueta 'exemplo' continua na linha");
    // cada linha mostra que é tocável: uma seta discreta à direita, escondida do leitor de tela (o rótulo já diz "Editar")
    const setas = await p.avaliar(() => [...document.querySelectorAll("#mesLista .n-lanc")].map((b) => { const s = b.querySelector(".n-seta"); if (!s) return "sem"; const r = s.getBoundingClientRect(), v = b.querySelector(".val").getBoundingClientRect(); return s.getAttribute("aria-hidden") === "true" && r.width > 0 && r.left >= v.right - 1 ? "ok" : "ruim"; }));
    igual(setas.join(","), "ok,ok,ok,ok,ok,ok,ok", "seta de tocar à direita de cada linha (5 gastos e 2 parcelas)");
    igual(await p.avaliar(() => document.querySelectorAll('#mesLista [data-act="del-gasto"], #mesLista .act').length), 0, "a lista não tem mais os links Editar e Apagar");
    const id = await p.avaliar(() => [...document.querySelectorAll("#mesLista .n-lanc")].find((b) => b.textContent.includes("Uber")).dataset.id);
    const rotulo = await p.avaliar((id) => document.querySelector('.n-lanc[data-id="' + id + '"]').getAttribute("aria-label").replace(/\s+/g, " "), id);
    certo(/^Editar Uber/.test(rotulo) && rotulo.includes("R$ 18,50") && rotulo.includes("exemplo"), "o leitor de tela ouve o que a linha faz: " + rotulo);
    // a folha nova não tem o botão de apagar
    await p.clicar("#fab");
    igual(await p.visivel("#gApagar"), false, "lançar um gasto novo não mostra Apagar");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    // tocar na linha abre a edição com Apagar; o primeiro toque arma, o segundo apaga (a mesma confirmação da 1.9)
    await p.clicar('.n-lanc[data-id="' + id + '"]');
    certo(await p.visivel("#folhaGasto"), "tocar na linha devia abrir a folha");
    igual(await p.texto("#gHead"), "Editar gasto", "a folha abre em edição");
    igual(await p.avaliar(() => document.querySelector("#gValor").value), "18,5", "com o valor do gasto");
    certo(await p.visivel("#gApagar"), "a edição tem o botão Apagar");
    igual(await p.texto("#gApagar"), "Apagar gasto", "texto do botão");
    await p.clicar("#gApagar");
    igual(await p.texto("#gApagar"), "Toque de novo para apagar", "o primeiro toque só arma");
    certo(await p.visivel("#folhaGasto"), "a folha continua aberta depois do primeiro toque");
    const existe = () => p.avaliar((id) => Object.values(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses).some((m) => (m.gastos || []).some((g) => g.id === id)), id);
    igual(await existe(), true, "o gasto ainda existe depois do primeiro toque");
    await p.clicar("#gApagar"); await p.espera(150);
    igual(await existe(), false, "o segundo toque apaga");
    igual(await p.visivel("#folhaGasto"), false, "a folha fecha depois de apagar");
    igual(await p.texto("#toast"), "Gasto apagado", "aviso");
    igual(await p.abaAtual(), "mes", "continua no Mês");
    // a confirmação desarma sozinha, como na 1.9
    await p.clicar("#mesLista .n-lanc");
    await p.clicar("#gApagar"); await p.espera(3700);
    igual(await p.texto("#gApagar"), "Apagar gasto", "a confirmação desarma depois de uns segundos");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
  },
  "Armar o Apagar na folha de edição não mexe nos campos do gasto": async (p) => {
    // gasto com uma forma que saiu da lista de formas (o select da folha ganha uma opção só para ela)
    const semear = () => p.avaliar(() => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, formas: ["Pix", "Débito", "Crédito"],
        caixinhas: [{ id: "a", nome: "Casa", cor: "#9C9BF5" }, { id: "b", nome: "Lazer", cor: "#E3C98A" }], limitesPadrao: { a: 500, b: 300 },
        meses: { [k]: { gastos: [{ id: "g1", valor: 42, descricao: "Feira", caixinha: "b", forma: "Cheque", data: k + "-02" }] } } }));
      return k;
    });
    const gravado = () => p.avaliar(() => { const m = Object.values(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses)[0]; const g = m.gastos.find((x) => x.id === "g1"); return [g.forma, g.caixinha, g.valor, g.descricao, g.data].join("|"); });
    for (const esperar of [false, true]) {
      const k = await semear(); await p.recarregar(); await p.aba("mes"); await abrirLancT(p);
      await p.clicar('#mesLista .n-lanc[data-id="g1"]');
      igual(await p.avaliar(() => document.querySelector("#gForma").value), "Cheque", "a folha abre com a forma do gasto");
      await p.clicar("#gApagar");
      igual(await p.texto("#gApagar"), "Toque de novo para apagar", "Apagar armado");
      if (esperar) { await p.espera(3700); igual(await p.texto("#gApagar"), "Apagar gasto", "desarmou sozinho"); }
      const tela = await p.avaliar(() => ["#gForma", "#gValor", "#gDesc", "#gData"].map((q) => document.querySelector(q).value).concat([(document.querySelector('input[name="gCx"]:checked') || {}).value]).join("|"));
      igual(tela, "Cheque|42|Feira|" + k + "-02|b", "os campos da folha depois de armar" + (esperar ? " e desarmar" : ""));
      await p.clicar("#gBtn"); await p.espera(150);
      igual(await gravado(), "Cheque|b|42|Feira|" + k + "-02", "o gasto salvo depois de desistir de apagar" + (esperar ? " (com o desarme automático)" : ""));
    }
  },
  "Editar gasto de caixinha apagada não o move sem a pessoa ver": async (p) => {
    // g1 é de uma caixinha que foi apagada ("z"); antes de editar, a folha estava com o Lazer marcado
    const k = await p.avaliar(() => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, formas: ["Pix", "Débito", "Crédito"],
        caixinhas: [{ id: "a", nome: "Casa", cor: "#9C9BF5" }, { id: "b", nome: "Lazer", cor: "#E3C98A" }], limitesPadrao: { a: 500, b: 300 },
        meses: { [k]: { gastos: [{ id: "g1", valor: 42, descricao: "Antigo", caixinha: "z", forma: "Pix", data: k + "-02" }] } } }));
      return k;
    });
    await p.recarregar(); await p.aba("mes"); await abrirLancT(p);
    await p.clicar("#fab"); await p.clicar('input[name="gCx"][value="b"]'); await p.clicar('.folha-topo [data-act="folha-fechar"]');
    const marcada = () => p.avaliar(() => [...document.querySelectorAll('input[name="gCx"]:checked')].map((r) => r.value + ":" + document.querySelector('label[for="' + r.id + '"]').textContent.trim()).join(","));
    const gravado = () => p.avaliar(() => { const m = Object.values(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses)[0]; const g = m.gastos.find((x) => x.id === "g1"); return [g.caixinha, g.valor, g.descricao].join("|"); });
    await p.clicar('#mesLista .n-lanc[data-id="g1"]');
    const m1 = await marcada();
    certo(/^z:.*apagada/i.test(m1), "a folha devia mostrar que a caixinha do gasto foi apagada: " + m1);
    certo(/apagada/i.test(await p.texto("#gPrev")), "o aviso da folha devia dizer que a caixinha foi apagada: " + await p.texto("#gPrev"));
    // armar e desarmar o Apagar (redesenho do Mês) não troca a caixinha
    await p.clicar("#gApagar"); await p.espera(3700);
    igual((await marcada()).split(":")[0], "z", "a caixinha apagada continua marcada depois do redesenho");
    await p.clicar("#gBtn"); await p.espera(150);
    igual(await gravado(), "z|42|Antigo", "salvar sem mexer na caixinha mantém o gasto como está");
    // escolher outra caixinha continua movendo o gasto
    await p.clicar('#mesLista .n-lanc[data-id="g1"]');
    await p.clicar('input[name="gCx"][value="a"]');
    await p.clicar("#gBtn"); await p.espera(150);
    igual(await gravado(), "a|42|Antigo", "escolher a Casa move o gasto");
    igual(k.length, 7, "mês");
  },
  "Sair da edição sem salvar não deixa forma nem caixinha antigas na folha": async (p) => {
    await p.avaliar(() => {
      const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, formas: ["Pix", "Débito", "Crédito"],
        caixinhas: [{ id: "a", nome: "Casa", cor: "#9C9BF5" }, { id: "b", nome: "Lazer", cor: "#E3C98A" }], limitesPadrao: { a: 500, b: 300 },
        meses: { [k]: { gastos: [{ id: "g1", valor: 42, descricao: "Feira", caixinha: "z", forma: "Cheque", data: k + "-02" }] } } }));
    });
    await p.recarregar(); await p.aba("mes"); await abrirLancT(p);
    const folha = () => p.avaliar(() => ({ forma: document.querySelector("#gForma").value, formas: [...document.querySelector("#gForma").options].map((o) => o.value).join(","),
      cx: (document.querySelector('input[name="gCx"]:checked') || {}).value, cxs: [...document.querySelectorAll('input[name="gCx"]')].map((r) => r.value).join(",") }));
    const jeitos = { "no X": () => p.clicar('.folha-topo [data-act="folha-fechar"]'), "com Esc": () => tecla(p, "Escape"), "pelo Voltar": () => p.avaliar(() => history.back()) };
    for (const [jeito, fechar] of Object.entries(jeitos)) {
      await p.clicar('#mesLista .n-lanc[data-id="g1"]');
      const f0 = await folha();
      igual(f0.forma + "|" + f0.cx, "Cheque|z", "a edição abre com a forma e a caixinha do gasto");
      await fechar(); await p.espera(250);
      igual(await p.visivel("#folhaGasto"), false, "a folha fechou " + jeito);
      await p.clicar("#fab");
      const f = await folha();
      igual(f.formas, "Pix,Débito,Crédito", "fechando " + jeito + ", o próximo lançamento só oferece as formas da lista");
      igual(f.cxs, "a,b", "fechando " + jeito + ", o próximo lançamento só oferece as caixinhas que existem");
      certo(f.forma !== "Cheque" && ["a", "b"].includes(f.cx), "fechando " + jeito + ", o próximo lançamento não sai com a forma ou a caixinha antigas: " + JSON.stringify(f));
      await p.clicar('.folha-topo [data-act="folha-fechar"]');
    }
  },
  "Metas não fala em investimentos no título": async (p) => {
    await comExemplo(p); await p.aba("metas");
    igual(await p.texto("#v-metas h2"), "Metas", "título da tela");
    certo(!/investiment/i.test(await p.texto("#v-metas .vhead")), "o cabeçalho de Metas não fala em investimentos: " + await p.texto("#v-metas .vhead"));
    certo(!/investiment/i.test(await p.avaliar(() => [...document.querySelectorAll("#v-guia summary")].map((s) => s.textContent).join(" | "))), "o guia não chama a seção de investimentos");
  },
  "Troca de aba e folha têm passagem, e param com reduzir movimento": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.espera(2300);
    const naTela = (q) => p.avaliar((q) => document.querySelector(q).getAnimations().map((a) => Math.round(a.effect.getComputedTiming().endTime)), q);
    // toca na aba e lê as animações no mesmo instante (a passagem dura menos que a espera do p.aba)
    const irPara = (aba) => p.avaliar((aba) => { document.querySelector('.tabs a[data-tab="' + aba + '"]').click(); return document.querySelector("#v-" + aba).getAnimations().map((a) => Math.round(a.effect.getComputedTiming().endTime)); }, aba);
    const passagem = await irPara("mes");
    certo(passagem.length > 0, "trocar de aba devia ter uma passagem curta");
    certo(passagem.every((ms) => ms <= 180), "a passagem entre abas passa de 180 ms: " + passagem.join(","));
    await p.espera(250);
    igual((await naTela("#v-mes")).length, 0, "a passagem termina sozinha");
    await p.clicar("#fab"); await p.espera(20);
    certo((await naTela(".folha-caixa")).length > 0, "a folha devia subir com movimento");
    await p.espera(600);
    igual(await animando(p), 0, "nada fica animando depois da folha abrir");
    await p.clicar('.folha-topo [data-act="folha-fechar"]');
    // números do resumo contam ao entrar na tela, e terminam no valor real
    await p.aba("cartao"); await p.espera(40);
    const contando = await p.texto("#cartResumo .big");
    await p.espera(900);
    igual(await p.texto("#cartResumo .big"), "R$ 111,40", "o total da fatura termina no valor real");
    certo(contando !== "R$ 111,40", "o total da fatura devia contar ao entrar: " + contando);
    // uma ação nova interrompe a contagem: o valor na tela é o real na hora
    await p.aba("metas"); await p.espera(40);
    await aportar(p, "Viagem", 100); await p.espera(30);
    igual(await p.texto("#metasResumo .big"), "R$ 3.000,00", "aportar no meio da contagem mostra o valor real");
    // com "reduzir movimento", nada disso se move
    await p.reduzir(true);
    igual((await irPara("mes")).length, 0, "com reduzir movimento, a troca de aba não se move");
    await p.aba("cartao"); await p.espera(20);
    igual(await p.texto("#cartResumo .big"), "R$ 111,40", "com reduzir movimento o número já vem pronto");
    await p.clicar("#fab"); await p.espera(20);
    igual(await animando(p), 0, "com reduzir movimento, a folha não se move");
  } },
  "Tema com brilho: importa, aplica e exporta": async (p) => {
    await comExemplo(p);
    const tema = { formato: "orologia-tema", versao: 1, nome: "Brilho de teste", fundo: "#101820", card: "#18242E", texto: "#EEF4F8", suave: "#9FB2C0", destaque: "#6FB7FF", secundaria: "#F2C879", brilho: "#e0457b", raio: 16, fonte: "padrao" };
    await colarTema(p, tema);
    igual(await varCss(p, "--bg"), "#101820", "o tema importado vale na hora");
    igual(await varCss(p, "--glow"), "#E0457B", "o clarão do fundo usa o brilho do tema");
    const guardado = (await lerTemaGuardado(p)).meus.find((t) => t.nome === "Brilho de teste");
    igual(guardado && guardado.brilho, "#E0457B", "o brilho fica guardado com o tema");
    const ex = await temaExportado(p);
    igual(ex.brilho, "#E0457B", "a exportação leva o brilho");
    igual(ex.formato + "|" + ex.versao + "|" + ex.destaque, "orologia-tema|1|#6FB7FF", "o formato continua o mesmo (versão 1)");
    await p.recarregar();
    igual(await varCss(p, "--glow"), "#E0457B", "o brilho continua depois de abrir de novo");
    // #RGB também vale para o brilho; brilho inválido recusa o tema com um aviso que diz o campo
    await colarTema(p, Object.assign({}, tema, { nome: "Curto", brilho: "#f0a" }));
    igual(await varCss(p, "--glow"), "#FF00AA", "brilho em #RGB é convertido");
    const antes = (await lerTemaGuardado(p)).meus.length;
    await colarTema(p, Object.assign({}, tema, { nome: "Ruim", brilho: "rosa" }));
    certo(/brilho/i.test(await p.texto("#toast")), "o aviso devia falar do brilho: " + await p.texto("#toast"));
    igual((await lerTemaGuardado(p)).meus.length, antes, "tema com brilho inválido não entra");
    // um tema criado na Aparência também leva o brilho escolhido
    await p.clicar('[data-tm="criar"]');
    await p.digitar("#tm-brilho", "#33cc99");
    igual(await varCss(p, "--glow"), "#33CC99", "mexer no brilho do tema em edição muda o clarão na hora");
    await p.clicar('[data-tm="salvar"]');
    igual((await temaExportado(p)).brilho, "#33CC99", "o tema salvo exporta o brilho escolhido");
    // "Automático" tira o brilho escolhido: o clarão volta a seguir o destaque e o tema é salvo sem o campo
    await p.clicar('[data-tm="criar"]');
    await p.digitar("#tm-brilho", "#ff2200");
    igual(await varCss(p, "--glow"), "#FF2200", "brilho escolhido no tema novo");
    await p.avaliar(() => document.querySelector("#tm-brilho").scrollIntoView({ block: "center" })); await p.print("24-editor-tema-360");
    await p.clicar('[data-tm="brilho-auto"]');
    igual(await varCss(p, "--glow"), misturar("#6FB7FF", "#101820", 0.35), "Automático: o clarão volta a seguir o destaque");
    await p.digitar("#tmNome", "Automático");
    await p.clicar('[data-tm="salvar"]');
    const auto = (await lerTemaGuardado(p)).meus.find((t) => t.nome === "Automático");
    igual(auto && "brilho" in auto, false, "o tema salvo depois do Automático não tem brilho");
    igual(await varCss(p, "--glow"), misturar("#6FB7FF", "#101820", 0.35), "e o clarão continua o derivado");
    igual("brilho" in (await temaExportado(p)), false, "um tema sem brilho exporta sem o campo");
  },
  "Tema sem brilho continua valendo": async (p) => {
    await comExemplo(p);
    // o exemplo do README de antes da 2.0 (sem brilho), como o Orolon Player exporta
    const antigo = `{
  "formato": "orologia-tema",
  "versao": 1,
  "nome": "Orologia Noite",
  "fundo": "#110E18",
  "card": "#1C1827",
  "texto": "#EEEAF5",
  "suave": "#A49EB8",
  "destaque": "#9C9BF5",
  "secundaria": "#E3C98A",
  "raio": 14,
  "fonte": "padrao"
}`;
    await colarTema(p, antigo);
    igual(await p.texto("#toast"), 'Tema "Orologia Noite" importado', "o tema antigo entra");
    igual(await varCss(p, "--bg"), "#110E18", "e vale na hora");
    igual(await varCss(p, "--glow"), misturar("#9C9BF5", "#110E18", 0.35), "sem brilho, o clarão vem do destaque");
    const guardado = (await lerTemaGuardado(p)).meus.find((t) => t.nome === "Orologia Noite");
    igual("brilho" in guardado, false, "o tema guardado continua sem brilho (segue o destaque)");
    // editar o destaque de um tema sem brilho muda o clarão junto
    await p.clicar('[data-tm="editar"][data-id="' + guardado.id + '"]');
    await p.digitar("#tm-destaque", "#ff8800");
    igual(await varCss(p, "--glow"), misturar("#FF8800", "#110E18", 0.35), "sem brilho, mudar o destaque muda o clarão");
    await p.clicar('[data-tm="cancelar"]');
    const ex = await temaExportado(p);
    igual("brilho" in ex, false, "tema sem brilho exporta sem o campo (reimportado, o clarão continua seguindo o destaque)");
    for (const k of ["formato", "versao", "nome", "fundo", "card", "texto", "suave", "destaque", "secundaria", "raio", "fonte"]) igual(ex[k], JSON.parse(antigo)[k], "campo " + k + " exportado igual");
    // um tema próprio da 1.9 (sem brilho) guardado no aparelho abre igual
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: "tmeu1", meus: [{ id: "tmeu1", nome: "Meu roxo", fundo: "#1A1030", card: "#2A1F45", texto: "#F5F0FF", suave: "#B8A8D8", destaque: "#C78BFF", secundaria: "#FFD27A", raio: 16, fonte: "padrao" }] })));
    await p.recarregar();
    igual(await varCss(p, "--bg"), "#1A1030", "tema próprio da 1.9 continua aplicado");
    igual(await varCss(p, "--glow"), misturar("#C78BFF", "#1A1030", 0.35), "com o clarão do destaque");
  },
  "Todos os temas de fábrica passam no contraste": async (p) => {
    await comExemplo(p); await p.aba("ajustes/aparencia");
    const ids = await p.avaliar(() => [...document.querySelectorAll('#temaBox [data-tm="usar"]')].map((b) => b.dataset.id));
    for (const v of ["noite", "dia", "g-brasa", "g-entardecer", "g-folha", "g-mare", "g-meia-noite", "g-papel"]) certo(ids.includes(v), "o tema de antes continua: " + v);
    const novos = ids.filter((i) => !["noite", "dia", "g-brasa", "g-entardecer", "g-folha", "g-mare", "g-meia-noite", "g-papel"].includes(i));
    certo(novos.length >= 5 && novos.length <= 6, "de 5 a 6 temas novos: " + novos.join(","));
    certo(novos.every((i) => /^g-[a-z-]+$/.test(i)), "temas novos com id g-…: " + novos.join(","));
    const claros = await p.avaliar((ns) => ns.filter((i) => !window.TemaCx.escuro(window.TemaCx.porId(i))).length, novos);
    certo(claros >= 2 && novos.length - claros >= 2, "temas novos claros e escuros: " + claros + " claros de " + novos.length);
    for (const id of ids) {
      await p.clicar('#temaBox [data-tm="usar"][data-id="' + id + '"]');
      // a mesma tabela de contraste que a pessoa vê ao criar um tema a partir do ativo
      await p.clicar('[data-tm="criar"]');
      const linhas = await p.avaliar(() => [...document.querySelectorAll("#tmCtr .ctr")].map((l) => l.textContent.replace(/\s+/g, " ").trim()));
      igual(linhas.length, 5, "linhas de contraste");
      const fracas = linhas.filter((l) => /fraco/.test(l));
      igual(fracas.join(" | "), "", "contraste do tema " + id);
      await p.clicar('[data-tm="cancelar"]');
      // além da tabela: etiquetas ok/passou e o + legíveis
      const extra = await p.avaliar(() => {
        const v = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), C = window.TemaCx.contraste;
        return { ok: C(v("--ok"), v("--bg")), over: C(v("--over"), v("--bg")), tinta: Math.min(C(v("--accent-ink"), v("--accent")), C(v("--accent-ink"), v("--fab-fim"))) };
      });
      certo(extra.ok >= 3 && extra.over >= 3, `etiquetas ok/passou legíveis no tema ${id}: ` + JSON.stringify(extra));
      certo(extra.tinta >= 3, `o + legível nas duas pontas do degradê no tema ${id}: ` + JSON.stringify(extra));
    }
  },
  "Tema fora do padrão não some com os cartões": async (p) => {
    await comExemplo(p);
    const base = { raio: 16, fonte: "padrao" };
    const casos = {
      "tema claro": { id: "tc1", nome: "Claro", fundo: "#FAFAF7", card: "#FFFFFF", texto: "#222222", suave: "#5C5C5C", destaque: "#2F6FD6", secundaria: "#9A4B2F" },
      "card igual ao fundo (escuro)": { id: "tc2", nome: "Chapado", fundo: "#14141A", card: "#14141A", texto: "#EDEDF2", suave: "#A0A0AE", destaque: "#8FA0FF", secundaria: "#E3C98A" },
      "card igual ao fundo (claro)": { id: "tc3", nome: "Chapado claro", fundo: "#F4F4F4", card: "#F4F4F4", texto: "#1A1A1A", suave: "#575757", destaque: "#3355CC", secundaria: "#8C5E14" },
      "tema próprio sem brilho": { id: "tc4", nome: "Sem brilho", fundo: "#0F1A12", card: "#1A2A1E", texto: "#EAF5EC", suave: "#9DB8A2", destaque: "#7FD98F", secundaria: "#F0C674" },
    };
    for (const [caso, t] of Object.entries(casos)) {
      await p.avaliar((t) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: t.id, meus: [t] })), Object.assign({}, base, t));
      await p.recarregar();
      igual(await varCss(p, "--bg"), t.fundo, "tema aplicado (" + caso + ")");
      for (const sel of ["#inProx", "#inCx .n-bloco[data-cx]", ".tabs"]) {
        const c = await coresSobreFundo(p, sel);
        certo(c.cBorda >= 1.15, `${caso}: a borda de ${sel} some no fundo (${c.cBorda.toFixed(2)}): ` + JSON.stringify(c));
        certo(c.cTexto >= 4.5, `${caso}: o texto de ${sel} fica ilegível (${c.cTexto.toFixed(2)}): ` + JSON.stringify(c));
      }
      await p.aba("mes");
      for (const sel of ["#v-mes .n-lancs", "#v-mes details", "#mesBoxes .box"]) {
        const c = await coresSobreFundo(p, sel);
        certo(c.cBorda >= 1.15 && c.cTexto >= 4.5, `${caso}: cartão do Mês (${sel}) ` + JSON.stringify(c));
      }
      // 2.3: o cartão do ritmo saiu do Início; o dos Gráficos é o mesmo vidro
      await p.aba("graficos");
      const cr = await coresSobreFundo(p, "#mesPGraf .n-larga");
      certo(cr.cBorda >= 1.15 && cr.cTexto >= 4.5, `${caso}: cartão do ritmo nos Gráficos ` + JSON.stringify(cr));
      await p.aba("inicio");
    }
  },
  "Galeria mostra miniaturas e trocar de tema vale na hora": async (p) => {
    await comExemplo(p); await p.aba("ajustes/aparencia");
    const minis = await p.avaliar(() => [...document.querySelectorAll('#temaBox .tema-card [data-tm="usar"]')].map((b) => {
      const t = window.TemaCx.porId(b.dataset.id), m = b.querySelector("svg.n-mini");
      if (!m) return b.dataset.id + ": sem miniatura";
      const cor = (q, a) => { const e = m.querySelector(q); return e ? (e.getAttribute(a) || "").toUpperCase() : "falta " + q; };
      const erros = [];
      if (cor(".n-mini-fundo", "fill") !== t.fundo) erros.push("fundo " + cor(".n-mini-fundo", "fill"));
      if (cor(".n-mini-arco", "stroke") !== t.destaque) erros.push("arco " + cor(".n-mini-arco", "stroke"));
      if (!m.querySelector(".n-mini-bloco")) erros.push("sem bloco");
      if (cor(".n-mini-barra", "fill") !== t.card) erros.push("barra " + cor(".n-mini-barra", "fill"));
      if (!m.querySelector(".n-mini-mais")) erros.push("sem o +");
      if (m.getAttribute("aria-hidden") !== "true") erros.push("a miniatura devia ficar fora do leitor de tela");
      const r = m.getBoundingClientRect();
      if (r.width < 90 || r.height < 50) erros.push("pequena demais " + r.width + "x" + r.height);
      return erros.length ? b.dataset.id + ": " + erros.join(", ") : "";
    }).filter(Boolean));
    igual(minis.join(" | "), "", "cada tema mostra uma miniatura do Início com as cores dele");
    // a etiqueta Claro/Escuro do cartão usa o mesmo critério do app (o que decide o color-scheme e os tons do tema)
    const etiquetas = await p.avaliar(() => [...document.querySelectorAll("#temaBox .tema-card")].map((c) => {
      const b = c.querySelector('[data-tm="usar"]'), t = b && window.TemaCx.porId(b.dataset.id);
      if (!t || !t.fixo) return "";
      const esperada = window.TemaCx.escuro(t) ? "Escuro" : "Claro", h = c.querySelector(".hint").textContent.trim();
      return h === esperada ? "" : `${t.id}: "${h}", o app trata como ${esperada}`;
    }).filter(Boolean));
    igual(etiquetas.join(" | "), "", "etiqueta Claro/Escuro igual ao critério do app");
    const n = await p.avaliar(() => document.querySelectorAll('#temaBox [data-tm="usar"]').length);
    certo(n >= 13, "temas de fábrica na Aparência: " + n);
    certo(!/apoiador|premium|pago|comprar|desbloque/i.test(await p.texto("#v-ajustes")), "nada de tema pago ou Apoiador na Aparência");
    // trocar de tema vale na hora, sem recarregar
    const alvo = await p.avaliar(() => [...document.querySelectorAll('#temaBox [data-tm="usar"]')].map((b) => b.dataset.id).filter((i) => !["noite", "dia", "g-brasa", "g-entardecer", "g-folha", "g-mare", "g-meia-noite", "g-papel"].includes(i))[0]);
    const fundo = await p.avaliar((i) => window.TemaCx.porId(i).fundo, alvo);
    await p.clicar('#temaBox [data-tm="usar"][data-id="' + alvo + '"]');
    igual(await varCss(p, "--bg"), fundo, "o tema novo vale na hora");
    igual(await p.avaliar((i) => document.querySelector('#temaBox [data-tm="usar"][data-id="' + i + '"]').getAttribute("aria-pressed") + "|" + document.querySelectorAll('#temaBox [aria-pressed="true"]').length, alvo), "true|1", "só o tema escolhido fica marcado");
    igual(await p.avaliar(() => document.querySelector('meta[name="theme-color"]').getAttribute("content").toUpperCase()), fundo, "a cor da barra do navegador acompanha");
    await p.recarregar();
    igual(await varCss(p, "--bg"), fundo, "o tema escolhido fica salvo");
    igual((await lerTemaGuardado(p)).atual, alvo, "guardado na chave do tema");
  },
  "Visual leve: a chave liga e desliga; o automático grava e não religa depois de desligado à mão": { movimento: true, fn: async (p) => {
    // os avisos (toast) que aparecem a cada carregamento ficam anotados em window.__avisos
    await p.injetar(`window.__avisos = []; document.addEventListener("DOMContentLoaded", () => { const t = document.getElementById("toast"); new MutationObserver(() => { if (!t.hidden) window.__avisos.push(t.textContent); }).observe(t, { attributes: true, childList: true, characterData: true, subtree: true }); });`);
    const leve = () => p.avaliar(() => document.documentElement.hasAttribute("data-leve"));
    const guardado = async () => (await lerTemaGuardado(p)).leve;
    const avisosLeve = () => p.avaliar(() => window.__avisos.filter((a) => /visual leve/i.test(a)).length);
    const chave = async () => { await p.aba("ajustes/aparencia"); const r = await p.avaliar(() => ({ marcada: document.querySelector("#tgLeve").checked, nota: (document.querySelector("#tgLeveNota") || {}).textContent || "", notaVisivel: !!document.querySelector("#tgLeveNota") && !document.querySelector("#tgLeveNota").hidden })); await p.aba("inicio"); return r; };
    // 1) Prova: sem o gancho, o Chrome dos testes abre rápido e o visual leve não liga sozinho
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: "noite", meus: [] }))); // chave da 1.9, sem "leve"
    await comExemplo(p); await p.recarregar(); await p.espera(2200);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "longa", "a abertura longa tocou");
    igual(await leve(), false, "sem quadros lentos o visual leve não liga");
    igual(await guardado(), undefined, "e nada é gravado");
    igual((await chave()).marcada, false, "a chave começa desligada");
    // 2) abertura com quadros lentos: liga sozinho, grava 'auto', avisa uma vez e aparece na chave
    await p.injetar("window.__quadroLento = 80;");
    await p.recarregar(); await p.espera(2200);
    igual(await leve(), true, "quadros lentos na abertura ligam o visual leve");
    igual(await guardado(), "auto", "o ligar sozinho fica gravado");
    igual(await avisosLeve(), 1, "avisa uma vez");
    const c1 = await chave();
    certo(c1.marcada && c1.notaVisivel && /automaticamente/i.test(c1.nota), "a chave mostra que ligou sozinho: " + JSON.stringify(c1));
    // 3) abrir de novo: já abre leve, sem medir nem avisar outra vez
    await p.recarregar();
    igual(await leve(), true, "o visual leve já vem ligado na abertura seguinte");
    await p.espera(2200);
    igual(await avisosLeve(), 0, "não avisa de novo");
    // 4) a pessoa desliga: tira na hora, grava 'nao' e a próxima abertura lenta não religa
    await p.aba("ajustes/aparencia"); await p.clicar("#tgLeve");
    igual(await leve(), false, "desligar a chave tira o visual leve na hora");
    igual(await guardado(), "nao", "desligado à mão fica gravado");
    igual(await p.avaliar(() => document.querySelector("#tgLeveNota").hidden), true, "a nota de automático some");
    await p.aba("inicio"); await p.recarregar(); await p.espera(2200);
    igual(await p.avaliar(() => window.__quadroLento), 80, "a abertura continua lenta");
    igual(await leve(), false, "depois de desligado à mão, não religa sozinho");
    igual(await guardado(), "nao", "continua 'nao'");
    igual(await avisosLeve(), 0, "nem avisa");
    // 5) ligar e desligar à mão
    await p.aba("ajustes/aparencia"); await p.clicar("#tgLeve");
    igual(await leve() + "|" + await guardado(), "true|sim", "ligar à mão");
    await p.clicar("#tgLeve");
    igual(await leve() + "|" + await guardado(), "false|nao", "desligar à mão");
    // o tema escolhido e os temas próprios continuam na mesma chave
    igual((await lerTemaGuardado(p)).atual, "noite", "o tema continua guardado junto");
  } },
  "Visual leve automático: 30 quadros por segundo e um tropeço só não ligam": { movimento: true, fn: async (p) => {
    // aparelho em economia de bateria: o navegador limita a 30 quadros por segundo (todos com ~34 ms), sem lentidão de verdade
    await comExemplo(p);
    const leve = () => p.avaliar(() => document.documentElement.hasAttribute("data-leve"));
    await p.injetar("window.__quadroLento = 34;");
    await p.recarregar(); await p.espera(2200);
    igual(await p.avaliar(() => document.querySelector("#inResumo").dataset.abertura), "longa", "a abertura longa tocou");
    igual(await leve(), false, "30 quadros por segundo não ligam o visual leve");
    igual((await lerTemaGuardado(p)).leve, undefined, "e nada é gravado");
    // um tropeço só (ex.: fontes carregando a frio): um quadro de 400 ms no meio de quadros normais
    await p.injetar("window.__quadroLento = [16, 16, 16, 400, 16];");
    await p.recarregar(); await p.espera(2200);
    igual(await leve(), false, "um quadro longo só não liga o visual leve");
    igual((await lerTemaGuardado(p)).leve, undefined, "e nada é gravado");
  } },
  "Tema guardado estragado não impede o app de abrir": async (p) => {
    await comExemplo(p);
    for (const v of ["5", '"x"', "[]", "null", "true"]) {
      await p.avaliar((v) => localStorage.setItem("caixinhas-orologia-tema", v), v);
      await p.recarregar();
      igual(await p.avaliar(() => typeof window.TemaCx), "object", "o motor de temas carrega com a chave " + v);
      igual(await varCss(p, "--bg"), "#110E18", "abre no tema padrão com a chave " + v);
      await p.aba("ajustes/aparencia");
      await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]');
      igual(await varCss(p, "--bg"), "#F2F0F7", "a Aparência funciona com a chave " + v);
      await p.clicar("#tgLeve"); await p.clicar("#tgLeve");
      igual((await lerTemaGuardado(p)).atual, "dia", "e grava de novo com a chave " + v);
      await p.aba("inicio");
    }
    // temas próprios estragados dentro de "meus" (não são objetos, sem as cores, cor inválida) saem ao ler; o bom fica
    const cores = { fundo: "#1A1030", card: "#2A1F45", texto: "#F5F0FF", suave: "#B8A8D8", destaque: "#C78BFF", secundaria: "#FFD27A", raio: 16, fonte: "padrao" };
    const meus = [5, null, "x", [], { id: "t1" }, { id: "t2", nome: "Sem cores", fundo: "#000000" }, Object.assign({ id: "t3", nome: "Brilho ruim", brilho: "azul" }, cores), Object.assign({ id: "tbom", nome: "Bom" }, cores)];
    await p.avaliar((meus) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: "t1", meus })), meus);
    await p.recarregar();
    igual(await p.avaliar(() => typeof window.TemaCx), "object", "o motor de temas carrega com temas próprios estragados");
    igual(await varCss(p, "--bg"), "#110E18", "o tema escolhido estragado cai no padrão");
    igual(await p.avaliar(() => window.TemaCx.estado.meus.map((t) => t.id).join(",")), "tbom", "só o tema próprio bom continua");
    await p.aba("ajustes/aparencia");
    await p.clicar('#temaBox [data-tm="usar"][data-id="tbom"]');
    igual(await varCss(p, "--bg"), "#1A1030", "a Aparência funciona e o tema bom vale");
    igual((await lerTemaGuardado(p)).meus.map((t) => t.id).join(","), "tbom", "ao gravar, os estragados não voltam");
  },
  "Editor de tema mostra como texto o que veio guardado": async (p) => {
    await comExemplo(p); await p.aba("ajustes/aparencia");
    // um tema próprio com HTML no lugar das cores (o que está guardado no aparelho pode ter sido mexido à mão)
    await p.avaliar(() => window.TemaCx.estado.meus.push({ id: "tinj", nome: "Injetado", fundo: '#110E18"><i id="injF"></i>', card: "#1C1827", texto: "#EEEAF5", suave: "#A49EB8", destaque: "#9C9BF5", secundaria: "#E3C98A", brilho: '<i id="injB"></i>', raio: 16, fonte: "padrao" }));
    await p.aba("ajustes/sobre"); await p.aba("ajustes/aparencia");
    await p.clicar('[data-tm="editar"][data-id="tinj"]');
    igual(await p.avaliar(() => document.querySelectorAll("#injF, #injB").length), 0, "nada do que veio guardado vira elemento na página");
    igual(await p.texto("#tmx-brilho"), '<i id="injB"></i>', "o brilho aparece como texto");
    igual(await p.texto("#tmx-fundo"), '#110E18"><i id="injF"></i>', "a cor aparece como texto");
    await p.clicar('[data-tm="cancelar"]');
  },
  "Cabeçalho do Mês e dos Gráficos com o mesmo arranjo em todas as fontes": async (p) => {
    await comExemplo(p);
    const mono = { id: "tmono", nome: "Mono", fundo: "#14141A", card: "#1E1E26", texto: "#EDEDF2", suave: "#A0A0AE", destaque: "#8FA0FF", secundaria: "#E3C98A", raio: 16, fonte: "mono" };
    // noite (Orologia), Grafite (do sistema), Papel (serifada) e um tema próprio com a fonte mono
    for (const [id, meus] of [["noite", []], ["g-grafite", []], ["g-papel", []], ["tmono", [mono]]]) {
      await p.avaliar((id, meus) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: id, meus })), id, meus);
      for (const [w, h] of [[360, 780], [320, 640]]) {
        await p.tamanho(w, h); await p.recarregar();
        for (const aba of ["mes", "graficos"]) {
          await p.aba(aba);
          // o nome de mês mais comprido, para o caso pior
          const r = await p.avaliar((aba) => {
            const v = document.querySelector("#v-" + (aba === "graficos" ? "mes" : aba)), h2 = v.querySelector(".vhead h2"), m = v.querySelector(".vhead .month");
            h2.querySelector(".cap").textContent = "Fevereiro de 2026";
            const a = h2.getBoundingClientRect(), b = m.getBoundingClientRect();
            return { mesmaLinha: b.top < a.bottom && b.left >= a.right - 1, dentro: b.right <= innerWidth + 0.5, h2: [Math.round(a.left), Math.round(a.top), Math.round(a.right), Math.round(a.bottom)], nav: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)] };
          }, aba);
          certo(r.mesmaLinha && r.dentro, `${aba} em ${w}px com o tema ${id}: as setas do mês ficam ao lado do título, dentro da tela ` + JSON.stringify(r));
          if (w === 360 && (id === "noite" || id === "g-grafite")) await p.print(`29-cabecalho-${aba}-${id}-${w}`);
        }
      }
    }
  },
  "Financiamento: o PRICE diz a verdade sobre a parcela": async (p) => {
    await calc(p, "fin");
    const ler = () => p.avaliar(() => ({
      sub: document.querySelector("#c-fin .fin-lado > div:nth-child(2) h4 small").textContent.trim(),
      ajuda: document.querySelector("#c-fin .fin-lado > div:nth-child(2)").textContent.replace(/\s+/g, " "),
    }));
    const caso = async (corr, extra) => { await p.digitar("#iCorr", corr); await p.digitar("#iExtra", extra); await p.espera(150); return ler(); };
    const parcelas = () => p.avaliar(() => [...document.querySelectorAll("#finPrice .r .num")].slice(0, 2).map((e) => e.textContent.trim()));
    let r = await caso("0", "");
    igual(r.sub, "parcela igual do começo ao fim", "sem correção nem extra");
    let [a, b] = await parcelas(); igual(a, b, "e de fato a primeira e a última parcela são iguais");
    r = await caso("4", "");
    [a, b] = await parcelas(); certo(a !== b, "com correção a parcela muda: " + a + " / " + b);
    certo(/corre/i.test(r.sub) && !/igual do começo ao fim/.test(r.sub), "com correção o texto diz que a parcela acompanha o índice: " + r.sub);
    r = await caso("0", "500");
    [a, b] = await parcelas(); certo(a !== b, "com amortização extra a última parcela é menor: " + a + " / " + b);
    certo(/última/i.test(r.sub) && !/igual do começo ao fim/.test(r.sub), "com amortização extra o texto avisa da última parcela: " + r.sub);
    r = await caso("0", "");
    igual(r.sub, "parcela igual do começo ao fim", "voltando ao caso simples, o texto volta");
  },
  "Fonte Cinzel vem dentro do app (site, cache e Android) e a política de segurança deixa carregar": async () => {
    const ler = (f) => readFileSync(join(RAIZ, f), "utf8");
    const html = ler("index.html");
    const m = html.match(/@font-face\s*\{[^}]*font-family:\s*"Cinzel"[^}]*url\(["']?([^"')]+)["']?\)/);
    certo(m, "sem @font-face da Cinzel no index.html");
    certo(existsSync(join(RAIZ, m[1])), "arquivo da fonte não existe: " + m[1]);
    igual(readFileSync(join(RAIZ, m[1])).subarray(0, 4).toString(), "wOF2", "arquivo da fonte é woff2");
    certo(existsSync(join(RAIZ, "fontes", "OFL.txt")), "falta a licença da fonte (fontes/OFL.txt)");
    certo(ler("sw.js").includes("'./" + m[1] + "'"), "a fonte não está na lista do sw.js");
    certo(/font-src 'self'/.test(html.match(/Content-Security-Policy" content="([^"]*)"/)[1]), "a política de segurança não libera fonte do próprio app");
    certo(/"fontes"/.test(ler("scripts/preparar-www.mjs")), "a pasta fontes não vai para o app Android (preparar-www.mjs)");
  },
  "Títulos usam a Cinzel de verdade (carregada do próprio app, não a reserva do aparelho)": async (p) => {
    const ok = await p.avaliar(async () => { await document.fonts.load('700 28px "Cinzel"'); return [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Cinzel" && f.status === "loaded"); });
    igual(ok, true, "Cinzel carregada");
  },
  "Fonte Figtree (texto) vem dentro do app, com licença e no cache do site": async () => {
    const ler = (f) => readFileSync(join(RAIZ, f), "utf8");
    const m = ler("index.html").match(/@font-face\s*\{[^}]*font-family:\s*"Figtree"[^}]*url\(["']?([^"')]+)["']?\)/);
    certo(m, "sem @font-face da Figtree no index.html");
    igual(readFileSync(join(RAIZ, m[1])).subarray(0, 4).toString(), "wOF2", "arquivo da Figtree é woff2");
    certo(existsSync(join(RAIZ, "fontes", "OFL-figtree.txt")), "falta a licença da Figtree");
    certo(ler("sw.js").includes("'./" + m[1] + "'"), "a Figtree não está na lista do sw.js");
  },
  "Texto comum usa a Figtree de verdade (carregada do próprio app)": async (p) => {
    const ok = await p.avaliar(async () => { await document.fonts.load('600 15px "Figtree"'); return [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Figtree" && f.status === "loaded"); });
    igual(ok, true, "Figtree carregada");
  },
  "Versão é a mesma em todo lugar": async () => {
    const ler = (f) => readFileSync(join(RAIZ, f), "utf8");
    const versao = (ler("index.html").match(/const VERSION = '(\d+\.\d+\.\d+)';/) || [])[1];
    certo(versao, "VERSION no index.html");
    const lock = JSON.parse(ler("package-lock.json"));
    const achadas = {
      "CACHE do sw.js": (ler("sw.js").match(/const CACHE = 'caixinhas-v(\d+\.\d+\.\d+)';/) || [])[1],
      "package.json": JSON.parse(ler("package.json")).version,
      "package-lock.json": lock.version,
      "package-lock.json (pacote raiz)": lock.packages[""].version,
      "primeiro título do CHANGELOG.md": (ler("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+)/m) || [])[1],
    };
    const erradas = Object.entries(achadas).filter(([, v]) => v !== versao).map(([k, v]) => `${k}: ${v}`);
    igual(erradas.join(" | "), "", `tudo na versão ${versao} do index.html`);
    const [a, b] = versao.split(".");
    certo(ler("README.md").includes(`Novidades da ${a}.${b}`), `o README fala das novidades da ${a}.${b}`);
  },
  "Pacote da loja vira DA_LOJA": async () => {
    const html = readFileSync(join(RAIZ, "index.html"), "utf8");
    igual(html.split("const DA_LOJA = false;").length, 2, "o index.html tem a marca do pacote da loja uma vez, desligada");
    // roda o preparo da pasta www numa cópia mínima do app e devolve o index.html que iria para o Android
    const montar = async (loja, conteudo = html) => {
      const pasta = await mkdtemp(join(tmpdir(), "caixinhas-www-"));
      try {
        for (const f of ["manifest.webmanifest", "privacy.html", "icon.svg", "icon-192.png", "icon-512.png", "icon-maskable-512.png"]) await writeFile(join(pasta, f), "");
        await mkdir(join(pasta, "fontes")); await writeFile(join(pasta, "fontes", "cinzel.woff2"), "");
        await writeFile(join(pasta, "index.html"), conteudo);
        const r = spawnSync(process.execPath, [join(RAIZ, "scripts", "preparar-www.mjs")], { cwd: pasta, encoding: "utf8", env: Object.assign({}, process.env, { CX_LOJA: loja ? "1" : "" }) });
        return { status: r.status, erro: (r.stderr || "").trim(), html: existsSync(join(pasta, "www", "index.html")) ? readFileSync(join(pasta, "www", "index.html"), "utf8") : "" };
      } finally { await rm(pasta, { recursive: true, force: true }); }
    };
    const teste = await montar(false), loja = await montar(true);
    igual(teste.status, 0, "o preparo do APK de teste terminou bem (" + teste.erro + ")");
    certo(teste.html.includes("const DA_LOJA = false;"), "no APK de teste (e no site) o app não é o da loja");
    igual(loja.status, 0, "o preparo da loja terminou bem (" + loja.erro + ")");
    certo(loja.html.includes("const DA_LOJA = true;") && !loja.html.includes("const DA_LOJA = false;"), "no pacote da loja o app sabe que é o da loja");
    const semMarca = await montar(true, html.replace("const DA_LOJA = false;", ""));
    certo(semMarca.status !== 0 && /DA_LOJA/.test(semMarca.erro), "sem a marca, o preparo da loja para com erro em vez de montar um pacote que não sabe que é da loja: " + semMarca.status + " " + semMarca.erro);
    // o workflow da loja: manual, com ensaio, .aab assinado, sem o .teste, sem internet, segredos com o prefixo CX_
    const wl = readFileSync(join(RAIZ, ".github", "workflows", "android-loja.yml"), "utf8"), wt = readFileSync(join(RAIZ, ".github", "workflows", "android.yml"), "utf8");
    certo(/^on:\s*\n\s+workflow_dispatch:/m.test(wl) && !/^\s+push:/m.test(wl), "o workflow da loja só roda quando pedido");
    certo(/ensaio:/.test(wl) && /keytool -genkeypair/.test(wl), "tem o modo ensaio com chave descartável");
    certo(/CX_LOJA=1 npm run www/.test(wl), "monta a www com CX_LOJA=1");
    certo(/CX_LOJA=1 node scripts\/plugin-android\.mjs/.test(wl), "liga o plugin com CX_LOJA=1 (sem o .teste no identificador nem no nome)");
    certo(/applicationIdSuffix/.test(wl), "confere que o identificador não ficou com o .teste");
    certo(/node scripts\/chave-loja-android\.mjs/.test(wl) && /bundleRelease/.test(wl) && /\.aab/.test(wl), "gera o .aab assinado");
    certo(/android\.permission\.INTERNET"' "\$M"; then echo "::error/.test(wl), "falha se a permissão de internet voltar");
    for (const [nome, w] of [["loja", wl], ["APK de teste", wt]]) certo(/grep -q -E 'android\.permission\.\(SCHEDULE_EXACT_ALARM\|USE_EXACT_ALARM\)"' "\$M"; then echo "::error/.test(w), "o workflow " + nome + " falha se um alarme exato voltar");
    const segredos = [...wl.matchAll(/secrets\.(\w+)/g)].map((x) => x[1]);
    certo(segredos.length >= 3 && segredos.every((s) => s.startsWith("CX_")), "segredos com o prefixo CX_: " + segredos.join(","));
    certo(!/chave-teste-android/.test(wl), "o pacote da loja não usa a chave de teste");
    certo(!/^[^#\n]*CX_LOJA/m.test(wt), "o APK de teste não é o pacote da loja (CX_LOJA só pode aparecer em comentário)");
    // a chave de envio e o versionCode: (a*10000 + b*100 + c) * 10
    const pasta = await mkdtemp(join(tmpdir(), "caixinhas-loja-"));
    try {
      const proj = await projetoAndroidFalso(pasta);
      await writeFile(join(pasta, "index.html"), html);
      const r = spawnSync(process.execPath, [join(RAIZ, "scripts", "chave-loja-android.mjs")], { cwd: pasta, encoding: "utf8" });
      igual(r.status, 0, "o script da chave terminou bem (" + (r.stderr || "").trim() + ")");
      const g = readFileSync(join(proj, "build.gradle"), "utf8"), v = html.match(/const VERSION = '(\d+)\.(\d+)\.(\d+)';/).slice(1).map(Number);
      certo(g.includes(`versionCode ${(v[0] * 10000 + v[1] * 100 + v[2]) * 10}`) && g.includes(`versionName "${v.join(".")}"`), "versionCode pela regra da versão: " + (g.match(/versionCode \d+/) || [])[0]);
      certo(/signingConfig signingConfigs\.loja/.test(g) && /System\.getenv\("CX_CHAVE_SENHA"\)/.test(g) && /System\.getenv\("CX_CHAVE_ALIAS"\)/.test(g), "assina com a chave de envio, senha e apelido só das variáveis");
      // no ensaio o .aab nunca se confunde com o de verdade: versionName termina em -ensaio
      const p2 = await mkdtemp(join(tmpdir(), "caixinhas-loja-"));
      try {
        const proj2 = await projetoAndroidFalso(p2);
        await writeFile(join(p2, "index.html"), html);
        const r2 = spawnSync(process.execPath, [join(RAIZ, "scripts", "chave-loja-android.mjs")], { cwd: p2, encoding: "utf8", env: Object.assign({}, process.env, { CX_ENSAIO: "1" }) });
        igual(r2.status, 0, "o script da chave no ensaio terminou bem (" + (r2.stderr || "").trim() + ")");
        certo(readFileSync(join(proj2, "build.gradle"), "utf8").includes(`versionName "${v.join(".")}-ensaio"`), "no ensaio o versionName termina em -ensaio");
      } finally { await rm(p2, { recursive: true, force: true }); }
      certo(!/versionName "[^"]*-ensaio"/.test(g), "fora do ensaio o versionName é só a versão");
    } finally { await rm(pasta, { recursive: true, force: true }); }
    certo(/CX_ENSAIO: \$\{\{ inputs\.ensaio && '1' \|\| '' \}\}/.test(wl), "o workflow avisa o script da chave quando é ensaio");
    // o INTERNET é conferido no mesmo manifesto final nos dois workflows
    const padrao = (t) => (t.match(/-name AndroidManifest\.xml -path "([^"]+)"/) || [])[1];
    igual(padrao(wl), padrao(wt), "mesmo manifesto final conferido no workflow da loja e no do APK de teste");
    igual(((v) => (v[0] * 10000 + v[1] * 100 + v[2]) * 10)([2, 0, 0]), 200000, "a 2.0.0 vira 200000");
  },
  "Chrome que não abre: tenta de novo e diz o motivo": async () => {
    const prefixo = "caixinhas-chrome-falso-";
    const restos = () => readdirSync(tmpdir()).filter((f) => f.startsWith(prefixo)).length;
    // um "Chrome" que fica aberto sem nunca responder (o caso do servidor do GitHub ocupado) e um que fecha na hora
    for (const [caso, antes] of [["não responde", ["-e", "setTimeout(() => {}, 20000)", "--"]], ["fecha na hora", ["-e", "process.exit(3)", "--"]]]) {
      const t0 = Date.now();
      let erro = null;
      try { const cr = await abrirChrome({ exe: process.execPath, antes, prefixo, limite: 1200 }); await cr.fechar(); } catch (e) { erro = e; }
      certo(erro, `${caso}: devia falhar`);
      certo(/^o Chrome não abriu depois de 2 tentativas/.test(erro.message), `${caso}: mensagem clara: ` + erro.message);
      certo(/tentativa 1: .*tentativa 2: /.test(erro.message), `${caso}: tentou duas vezes: ` + erro.message);
      if (caso === "não responde") certo(Date.now() - t0 >= 2400, `${caso}: esperou o limite nas duas tentativas (${Date.now() - t0} ms)`);
      igual(restos(), 0, `${caso}: os perfis temporários foram apagados`);
    }
  },
  "Visual leve tira clarões e gradientes": async (p) => {
    // a chave fica antes da Galeria: quem recebeu o aviso automático acha sem rolar muito
    await p.aba("ajustes/aparencia");
    const topo = await p.avaliar(() => document.querySelector("#tgLeve").getBoundingClientRect().top + scrollY);
    certo(topo < 1170, "a chave do Visual leve devia estar no começo da Aparência (topo em " + topo + " px)");
    igual(await p.avaliar(() => !!(document.querySelector("#tgLeve").compareDocumentPosition([...document.querySelectorAll("#temaBox h3")].find((h) => h.textContent.trim() === "Galeria")) & Node.DOCUMENT_POSITION_FOLLOWING)), true, "a chave vem antes do título Galeria");
    await p.aba("inicio");
    await comExemplo(p);
    const visual = () => p.avaliar(() => {
      const cs = (q) => getComputedStyle(document.querySelector(q));
      return { corpo: cs("body").backgroundImage, bloco: cs("#inCx .n-bloco[data-cx]").backgroundImage, resumo: cs(".n-resumo") ? cs(".n-resumo").backgroundImage : "none",
        arco: cs("#arco .arco-luz").filter, barra: cs(".tabs").boxShadow, borrao: cs(".tabs").backdropFilter, mais: cs("#fab").boxShadow, vidro: cs("#inProx").boxShadow,
        borraoFolha: cs(".folha-caixa").backdropFilter, borraoAviso: cs(".toast").backdropFilter };
    });
    const antes = await visual();
    certo(/gradient/.test(antes.corpo) && /gradient/.test(antes.bloco) && antes.arco !== "none" && antes.barra !== "none", "sem o visual leve há clarões, gradientes e sombras: " + JSON.stringify(antes));
    certo(/blur/.test(antes.borrao) && /blur/.test(antes.borraoFolha) && /blur/.test(antes.borraoAviso), "sem o visual leve a barra, a folha e o aviso têm desfoque: " + JSON.stringify(antes));
    await p.aba("ajustes/aparencia"); await p.clicar("#tgLeve"); await p.aba("inicio");
    igual(await p.avaliar(() => document.documentElement.hasAttribute("data-leve")), true, "a chave põe data-leve no html");
    const depois = await visual();
    igual(JSON.stringify(depois), JSON.stringify({ corpo: "none", bloco: "none", resumo: "none", arco: "none", barra: "none", borrao: "none", mais: "none", vidro: "none", borraoFolha: "none", borraoAviso: "none" }), "o visual leve tira clarões, gradientes, sombras e desfoque (barra, folha e aviso)");
    // a cor da caixinha continua no bloco (sem gradiente, só uma cor chapada)
    const blocoCor = await p.avaliar(() => getComputedStyle(document.querySelector("#inCx .n-bloco[data-cx]")).backgroundColor);
    certo(blocoCor !== "rgba(0, 0, 0, 0)", "o bloco continua com fundo: " + blocoCor);
    await p.print("23-leve-noite-360");
    await p.aba("ajustes/aparencia"); await p.print("23-leve-aparencia-noite-360");
    await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); await p.aba("inicio");
    await p.print("23-leve-dia-360");
  },
  "Temas de fábrica legíveis no Início, Mês, Gráficos e folha (prints)": async (p) => {
    await comExemplo(p);
    const ANTIGOS = ["noite", "dia", "g-brasa", "g-entardecer", "g-folha", "g-mare", "g-meia-noite", "g-papel"];
    const ids = await p.avaliar(() => window.TemaCx.todos().filter((t) => t.fixo).map((t) => t.id));
    const largura = async (onde) => { const s = await p.avaliar(() => document.documentElement.scrollWidth - innerWidth); certo(s <= 0, `${onde} passa ${s}px da largura`); };
    for (const id of ids) {
      await p.avaliar((id) => { const o = JSON.parse(localStorage.getItem("caixinhas-orologia-tema") || "{}"); o.atual = id; localStorage.setItem("caixinhas-orologia-tema", JSON.stringify(o)); }, id);
      await p.tamanho(360, 780); await p.recarregar();
      await largura("Início " + id); await p.print(`24-tema-${id}-inicio-360`);
      if (ANTIGOS.includes(id)) continue;
      for (const t of ["mes", "graficos"]) { await p.aba(t); await largura(t + " " + id); await p.print(`24-tema-${id}-${t}-360`); }
      await p.aba("inicio"); await p.clicar("#fab"); await p.digitar("#gValor", "2000"); await p.avaliar(() => document.querySelector("#gValor").dispatchEvent(new Event("input", { bubbles: true })));
      await p.print(`24-tema-${id}-folha-360`); await p.clicar('.folha-topo [data-act="folha-fechar"]');
      await p.tamanho(1280, 800); await p.recarregar(); await largura("Início PC " + id); await p.print(`24-tema-${id}-inicio-1280`);
    }
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })), tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) {
        await p.tamanho(w, h); await p.recarregar(); await p.aba("ajustes/aparencia");
        await largura(`Aparência ${tema} ${w}`);
        const cortado = await p.avaliar(() => [...document.querySelectorAll("#temaBox .tema-card")].filter((c) => c.scrollWidth > c.clientWidth + 1).length);
        igual(cortado, 0, `cartões de tema sem estourar em ${w}px (${tema})`);
        // a galeria não cai para uma coluna no celular estreito
        const colunas = await p.avaliar(() => new Set([...[...document.querySelectorAll("#temaBox .temas")].pop().querySelectorAll(":scope > .tema-card")].map((c) => Math.round(c.getBoundingClientRect().left))).size);
        certo(colunas >= 2, `a galeria tem ao menos duas colunas em ${w}px (${tema}): ${colunas}`);
        await p.print(`24-aparencia-${tema}-${w}`, true);
      }
    }
  },
  "Esqueci o PIN com a edição aberta: a folha fecha e o próximo lançamento é um gasto novo": async (p) => {
    await comExemplo(p);
    await p.aba("ajustes/pin"); await p.digitar("#pinNovo", "1234"); await p.digitar("#pinRep", "1234"); await p.clicar('[data-pin="ativar"]'); await p.espera(400);
    await p.aba("mes"); await abrirLancT(p); await p.clicar('#mesLista .n-lanc[data-act="ed-gasto"]');
    igual(await p.texto("#gHead"), "Editar gasto", "a folha abriu em edição");
    await p.clicar('[data-pin="agora"]');
    await p.clicar('#trava [data-tk="esqueci"]'); await p.clicar('#trava [data-tk="zerar"]'); await p.clicar('#trava [data-tk="zerar"]');
    await p.espera(500);
    igual(await p.visivel("#trava"), false, "apagar tudo destrava");
    igual(await p.avaliar(() => !document.querySelector("#folhaGasto").hidden), false, "a folha de edição fecha ao apagar tudo");
    igual(await p.texto("#gHead"), "Lançar gasto", "a folha sai da edição");
    igual(await p.abaAtual(), "inicio", "o app volta ao Início");
    igual(await p.avaliar(() => location.hash), "#inicio", "o endereço também é o do Início");
    await lancar(p, 7, "Café"); await p.espera(200);
    const gs = await p.avaliar(() => Object.values(JSON.parse(localStorage.getItem("caixinhas-orologia-v1")).meses).flatMap((m) => m.gastos || []));
    igual(gs.map((g) => g.descricao + ":" + g.valor).join(","), "Café:7", "o lançamento seguinte é um gasto novo, e o único");
  },
  "Contagem fora do Início não mexe no Início escondido": { movimento: true, fn: async (p) => {
    await comExemplo(p); await p.espera(3000); // a abertura do Início termina
    // conta o que muda dentro do Início (a própria tela ser escondida pela troca de aba não conta)
    await p.avaliar(() => { const v = document.querySelector("#v-inicio"); window.__mud = 0; new MutationObserver((l) => { window.__mud += l.filter((m) => m.target !== v).length; }).observe(v, { subtree: true, attributes: true, childList: true, characterData: true }); });
    await p.aba("cartao"); // o total da fatura conta até o valor (uma contagem fora do Início)
    await p.espera(1000);
    igual(await p.avaliar(() => window.__mud), 0, "o Início escondido foi redesenhado durante a contagem do Cartão");
    // e o Início continua certo quando volta
    await p.aba("inicio"); await p.espera(1500);
    igual(await p.texto("#inSobra"), "R$ 1.119,30", "a sobra do Início ao voltar");
  } },
  "Textos de ajuda falam do + e da engrenagem, não da navegação antiga": async (p) => {
    await p.clicar('[data-act="onb-skip"]');
    await p.aba("mes"); await abrirLancT(p);
    const vazio = await p.texto("#mesLista");
    certo(vazio.includes("Toque no +") && !vazio.includes("“Lançar”"), "o Mês vazio devia mandar tocar no +: " + vazio);
    await p.aba("guia");
    const g = await p.avaliar(() => document.querySelector("#v-guia").textContent.replace(/\s+/g, " "));
    certo(!g.includes("Mês → Lançar gasto"), "o guia ainda fala em Mês → Lançar gasto");
    certo(g.includes("Toque no +") && g.includes("+ Lançar"), "o guia devia falar do + (celular) e do + Lançar (computador)");
    certo(g.includes("engrenagem"), "o guia devia dizer que os Ajustes ficam na engrenagem");
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })), tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) {
        await p.tamanho(w, h); await p.recarregar(); await p.aba("guia");
        await p.avaliar(() => document.querySelectorAll("#v-guia details").forEach((d, i) => { d.open = i < 2; }));
        await p.print(`29-guia-${tema}-${w}`);
        await p.aba("mes"); await p.print(`29-mes-vazio-${tema}-${w}`);
      }
    }
  },
  "Pessoas: nomes já usados em “De quem é” viram pessoas da lista": async (p) => {
    await comPessoas(p, { compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 2, inicio: mesAtual(), dono: "Irmã" }] });
    const ops = await p.avaliar(() => [...document.querySelectorAll("#gDono option")].map((o) => o.value));
    certo(ops[0] === "" && ops.includes("p:Irmã") && ops.includes("__div") && ops.includes("__nova"), "opções de De quem é: " + JSON.stringify(ops));
    const l = await linhaPessoa(p, "Irmã");
    certo(l && l.includes("50,00"), "Irmã devia aparecer em Pessoas devendo 50,00: " + l);
  },
  "Pessoas: compra para uma pessoa nova cadastra a pessoa": async (p) => {
    await comPessoas(p);
    await lancarCompra(p, "Tênis", "120");
    await escolher(p, "#gDono", "__nova");
    certo(await p.visivel("#gDonoNovo"), "o campo do nome novo devia aparecer");
    await p.digitar("#gDonoNovo", "  Ana  ");
    await enviar(p, "#fGasto");
    const s = await guardado(p);
    igual(s.compras.length, 1, "compras salvas"); igual(s.compras[0].dono, "Ana", "dono da compra");
    certo((s.pessoas || []).some((x) => x.nome === "Ana"), "Ana devia virar pessoa cadastrada: " + JSON.stringify(s.pessoas));
    igual(await p.avaliar(() => document.querySelector("#gDono").value), "", "o formulário devia voltar para Minha");
    certo(!(await p.visivel("#gDonoNovo")), "o campo do nome novo devia sumir");
    certo(await p.avaliar(() => [...document.querySelectorAll("#gDono option")].some((o) => o.value === "p:Ana")), "Ana devia estar na lista");
    // nome novo vazio não salva
    await lancarCompra(p, "Boné", "30"); await escolher(p, "#gDono", "__nova"); await enviar(p, "#fGasto");
    igual((await guardado(p)).compras.length, 1, "compra sem o nome da pessoa nova não devia salvar");
  },
  "Pessoas: editar uma compra troca o dono sem criar outra": async (p) => {
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 2, inicio: mesAtual(), caixinha: "a", dono: "", criado: 5 }] });
    // cancelar não muda nada
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.avaliar(() => document.querySelector("#gDesc").value), "Fone", "a compra devia voltar à folha");
    igual(await p.avaliar(() => document.querySelector("#gBtn").textContent.trim()), "Salvar compra", "botão da folha na edição");
    await fecharFolhaT(p);
    igual(await p.avaliar(() => document.querySelector("#gBtn").textContent.trim()), "Lançar", "fechar devia voltar ao Lançar");
    igual(await p.avaliar(() => document.querySelector("#gDesc").value), "", "fechar devia limpar a folha");
    // editar e salvar
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    await escolher(p, "#gDono", "p:Ana"); await enviar(p, "#fGasto");
    const s = await guardado(p);
    igual(s.compras.length, 1, "editar não pode criar outra compra");
    const c = s.compras[0];
    igual([c.id, c.cartao, c.desc, c.valorParcela, c.parcelas, c.inicio, c.dono, c.criado].join("|"), ["c1", "k1", "Fone", 50, 2, mesAtual(), "Ana", 5].join("|"), "compra editada");
    certo((await p.texto("#cartResumo")).includes("de terceiros"), "a fatura devia mostrar a parte de terceiros");
    await abrirT(p, "dTerceiros");
    certo((await p.texto("#cartTerceiros")).includes("Ana"), "Ana devia aparecer em Quem te deve");
  },
  "Pessoas: compra dividida em partes iguais ou próprias; soma errada não salva": async (p) => {
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }] });
    await lancarCompra(p, "Mercado", "100", 2);
    await escolher(p, "#gDono", "__div");
    certo(await p.visivel("#gPartes"), "as partes deviam aparecer");
    await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Ana"]');
    igual((await partesNaTela(p)).join("|"), "50|50", "partes iguais do valor digitado");
    await enviar(p, "#fGasto");
    let s = await guardado(p);
    igual(s.compras.length, 1, "compra dividida salva");
    igual(canon(s.compras[0].partes), canon([{ p: "", v: 25 }, { p: "Ana", v: 25 }]), "partes por parcela");
    igual(s.compras[0].dono, "", "compra dividida grava dono vazio");
    certo((await p.texto("#cartResumo")).includes("25,00"), "sua parte devia ser 25,00: " + await p.texto("#cartResumo"));
    await abrirT(p, "dTerceiros");
    certo((await p.texto("#cartTerceiros")).includes("25,00"), "Ana devia dever 25,00 nesta fatura: " + await p.texto("#cartTerceiros"));
    // valores próprios
    await lancarCompra(p, "Show", "90"); await escolher(p, "#gDono", "__div");
    await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Ana"]');
    await p.digitar('#gPartes input[data-parte-v=""]', "30"); await p.digitar('#gPartes input[data-parte-v="Ana"]', "60");
    await enviar(p, "#fGasto");
    s = await guardado(p);
    igual(s.compras.length, 2, "compra com partes próprias salva");
    igual(canon(s.compras[1].partes), canon([{ p: "", v: 30 }, { p: "Ana", v: 60 }]), "partes próprias");
    // soma errada
    await lancarCompra(p, "Errada", "90"); await escolher(p, "#gDono", "__div");
    await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Ana"]');
    await p.digitar('#gPartes input[data-parte-v=""]', "30"); await p.digitar('#gPartes input[data-parte-v="Ana"]', "50");
    await enviar(p, "#fGasto");
    igual((await guardado(p)).compras.length, 2, "partes que não somam o valor não deviam salvar");
    // centavos: 10 em 3 parcelas dividido por 2: por parcela as partes somam a parcela
    await lancarCompra(p, "Pão", "10", 3); await escolher(p, "#gDono", "__div");
    await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Ana"]');
    await enviar(p, "#fGasto");
    s = await guardado(p); const c = s.compras[2];
    igual(Math.round(c.partes.reduce((a, x) => a + x.v, 0) * 100), Math.round(c.valorParcela * 100), "as partes por parcela somam a parcela");
    // só uma pessoa marcada: pede pelo menos duas
    await lancarCompra(p, "Só eu", "10"); await escolher(p, "#gDono", "__div"); await marcar(p, '#gPartes input[data-parte=""]'); await enviar(p, "#fGasto");
    igual((await guardado(p)).compras.length, 3, "divisão com uma pessoa só não devia salvar");
  },
  "Pessoas: renomear muda compras, dívidas e recebidos; nome que já existe junta": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Irmã", cor: "#E3C98A" }, { nome: "Ana", cor: "#C9A6F5" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 2, inicio: cur, dono: "Irmã" },
        { id: "c2", cartao: "k1", desc: "Mercado", valorParcela: 20, parcelas: 1, inicio: cur, dono: "", partes: [{ p: "", v: 10 }, { p: "Irmã", v: 10 }] },
        { id: "c3", cartao: "k1", desc: "Livro", valorParcela: 30, parcelas: 1, inicio: cur, dono: "Ana" }],
      dividas: [{ id: "d1", pessoa: "Irmã", desc: "Pix", valor: 40, data: cur + "-02", recebido: false }],
      recebidos: { [cur]: { "Irmã": true } } });
    await p.clicar('[data-act="p-edit"][data-p="Irmã"]');
    await p.digitar("#pNome", "Bia"); await p.clicar('[data-act="p-cor"][data-cor="#8FD3B4"]'); await p.clicar('[data-act="p-salvar"]');
    let s = await guardado(p);
    igual(s.compras[0].dono, "Bia", "dono da compra"); igual(s.compras[1].partes[1].p, "Bia", "parte da compra dividida");
    igual(s.dividas[0].pessoa, "Bia", "dívida avulsa"); igual(s.recebidos[cur].Bia, true, "recebido da fatura");
    certo(!("Irmã" in s.recebidos[cur]), "o nome velho devia sair dos recebidos");
    certo(!s.pessoas.some((x) => x.nome === "Irmã") && s.pessoas.some((x) => x.nome === "Bia" && x.cor === "#8FD3B4"), "pessoas: " + JSON.stringify(s.pessoas));
    // juntar com Ana: pede um segundo toque
    await p.clicar('[data-act="p-edit"][data-p="Bia"]'); await p.digitar("#pNome", "Ana"); await p.clicar('[data-act="p-salvar"]');
    igual((await guardado(p)).compras[0].dono, "Bia", "juntar com quem já existe pede um segundo toque");
    await p.clicar('[data-act="p-salvar"]');
    s = await guardado(p);
    certo(!JSON.stringify(s).includes("Bia"), "Bia devia sumir de tudo");
    igual(s.pessoas.filter((x) => x.nome === "Ana").length, 1, "uma Ana só");
    igual(s.compras[0].dono, "Ana", "compra da Bia agora é da Ana");
    igual(s.recebidos[cur].Ana, false, "a Ana não tinha pago esta fatura: junto, a fatura fica a receber");
  },
  "Pessoas: apagar só quem não tem compras nem dívidas": async (p) => {
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }, { nome: "Leo", cor: "#8FB8F5" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 2, inicio: mesAtual(), dono: "Ana" }] });
    await p.clicar('[data-act="p-edit"][data-p="Ana"]'); await p.clicar('[data-act="p-del"]'); await p.clicar('[data-act="p-del"]');
    let s = await guardado(p);
    certo(s.pessoas.some((x) => x.nome === "Ana") && s.compras[0].dono === "Ana", "Ana tem compra e não podia ser apagada");
    certo((await p.texto("#toast")).includes("Ana"), "devia avisar por que não apagou: " + await p.texto("#toast"));
    await p.clicar('[data-act="p-cancel"]');
    await p.clicar('[data-act="p-edit"][data-p="Leo"]'); await p.clicar('[data-act="p-del"]');
    certo((await guardado(p)).pessoas.some((x) => x.nome === "Leo"), "apagar pede um segundo toque");
    await p.clicar('[data-act="p-del"]');
    s = await guardado(p);
    certo(!s.pessoas.some((x) => x.nome === "Leo"), "Leo devia ser apagado");
    igual(await linhaPessoa(p, "Leo"), null, "Leo não devia aparecer mais");
    // cadastrar pela seção Pessoas
    await p.digitar("#pNovo", "Caio"); await enviar(p, "#fPessoa");
    certo((await guardado(p)).pessoas.some((x) => x.nome === "Caio"), "Caio devia ser cadastrado");
    await p.digitar("#pNovo", "caio "); await enviar(p, "#fPessoa");
    igual((await guardado(p)).pessoas.filter((x) => x.nome.toLowerCase() === "caio").length, 1, "nome repetido (sem diferença de maiúscula) não cadastra de novo");
  },
  "Pessoas: dívida fora do cartão é só anotação e soma no que a pessoa deve": async (p) => {
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }] });
    await escolher(p, "#dvPessoa", "p:Ana"); await p.digitar("#dvDesc", "Pix do almoço"); await p.digitar("#dvValor", "35,50");
    igual(await p.avaliar(() => document.querySelector("#dvData").value), hojeIso(), "a data começa em hoje");
    await enviar(p, "#fDivida");
    let s = await guardado(p);
    igual((s.dividas || []).length, 1, "dívida salva");
    const d = s.dividas[0];
    igual([d.pessoa, d.desc, d.valor, d.data, d.recebido].join("|"), ["Ana", "Pix do almoço", 35.5, hojeIso(), false].join("|"), "campos da dívida");
    certo(!Object.values(s.meses || {}).some((m) => (m.gastos || []).length || (m.entradas || []).length), "dívida não pode virar gasto nem entrada");
    certo((await linhaPessoa(p, "Ana")).includes("35,50"), "Ana devia dever 35,50: " + await linhaPessoa(p, "Ana"));
    certo((await p.texto("#dividasLista")).includes("Pix do almoço"), "a dívida devia aparecer na lista");
    await p.clicar(`[data-act="dv-rec"][data-id="${d.id}"]`);
    s = await guardado(p); igual(s.dividas[0].recebido, true, "marcada como recebida");
    certo(!(await linhaPessoa(p, "Ana")).includes("35,50"), "recebida não soma mais: " + await linhaPessoa(p, "Ana"));
    // pessoa nova pela própria dívida; sem valor não salva
    await escolher(p, "#dvPessoa", "__nova"); certo(await p.visivel("#dvNovo"), "campo do nome novo na dívida");
    await p.digitar("#dvNovo", "Leo"); await p.digitar("#dvDesc", "Dinheiro"); await p.digitar("#dvValor", "10"); await enviar(p, "#fDivida");
    s = await guardado(p); igual(s.dividas.length, 2, "dívida da pessoa nova"); certo(s.pessoas.some((x) => x.nome === "Leo"), "Leo cadastrado pela dívida");
    await escolher(p, "#dvPessoa", "p:Ana"); await p.digitar("#dvDesc", "Sem valor"); await p.digitar("#dvValor", ""); await enviar(p, "#fDivida");
    igual((await guardado(p)).dividas.length, 2, "dívida sem valor não salva");
    // apagar pede dois toques
    await p.clicar(`[data-act="dv-del"][data-id="${d.id}"]`); igual((await guardado(p)).dividas.length, 2, "apagar pede um segundo toque");
    await p.clicar(`[data-act="dv-del"][data-id="${d.id}"]`); igual((await guardado(p)).dividas.length, 1, "dívida apagada");
  },
  "Pessoas: o total soma as faturas até hoje não recebidas e as dívidas; Recebi tudo zera": async (p) => {
    const ant = mesAtual(-1), cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 3, inicio: ant, dono: "Ana" }],
      dividas: [{ id: "d1", pessoa: "Ana", desc: "Pix", valor: 20, data: cur + "-01", recebido: false }, { id: "d2", pessoa: "Ana", desc: "Pago", valor: 5, data: cur + "-01", recebido: true }] });
    certo((await linhaPessoa(p, "Ana")).includes("120,00"), "devia somar 50 + 50 (faturas até hoje) + 20: " + await linhaPessoa(p, "Ana"));
    await abrirT(p, "dTerceiros"); await p.clicar('#cartTerceiros [data-act="rec-toggle"][data-p="Ana"]');
    certo((await linhaPessoa(p, "Ana")).includes("70,00"), "com a fatura deste mês recebida, 70: " + await linhaPessoa(p, "Ana"));
    await p.clicar('[data-act="p-tudo"][data-p="Ana"]'); await p.clicar('[data-act="p-tudo"][data-p="Ana"]');
    const s = await guardado(p);
    igual(s.recebidos[ant].Ana, true, "fatura do mês passado marcada"); certo(s.dividas.every((x) => x.recebido), "dívidas marcadas");
    certo(!s.recebidos[mesAtual(1)] || !s.recebidos[mesAtual(1)].Ana, "fatura futura não é marcada");
    certo(!/\d,\d\d/.test(await linhaPessoa(p, "Ana")), "sem nada em aberto: " + await linhaPessoa(p, "Ana"));
  },
  "Pessoas (revisão): juntar não dá como recebida a parte de quem não pagou": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }, { nome: "Bia", cor: "#8FD3B4" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Livro", valorParcela: 30, parcelas: 1, inicio: cur, dono: "Ana" }, { id: "c2", cartao: "k1", desc: "Fone", valorParcela: 80, parcelas: 1, inicio: cur, dono: "Bia" }],
      recebidos: { [cur]: { Ana: true } } });
    await p.clicar('[data-act="p-edit"][data-p="Bia"]'); await p.digitar("#pNome", "Ana"); await p.clicar('[data-act="p-salvar"]'); await p.clicar('[data-act="p-salvar"]');
    const s = await guardado(p);
    igual(s.compras[1].dono, "Ana", "juntou");
    igual(s.recebidos[cur].Ana, false, "a Bia não tinha pago: junto, a fatura fica a receber");
    certo((await linhaPessoa(p, "Ana")).includes("110,00"), "Ana devia dever 30 + 80: " + await linhaPessoa(p, "Ana"));
  },
  "Pessoas (revisão): nomes estranhos não viram comando nem recebido": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { compras: [{ id: "c1", cartao: "k1", desc: "A", valorParcela: 10, parcelas: 1, inicio: cur, dono: "__div" },
      { id: "c2", cartao: "k1", desc: "B", valorParcela: 20, parcelas: 1, inicio: cur, dono: "constructor" },
      { id: "c3", cartao: "k1", desc: "C", valorParcela: 30, parcelas: 1, inicio: cur, dono: 'Zé "Aspas"]' }] });
    igual(await p.avaliar(() => [...document.querySelectorAll("#gDono option")].filter((o) => o.value === "__div").length), 1, "uma opção Dividida só");
    certo((await linhaPessoa(p, "constructor")).includes("20,00"), "constructor não pode parecer recebido: " + await linhaPessoa(p, "constructor"));
    await abrirT(p, "dTerceiros");
    certo((await p.texto("#cartTerceiros")).includes("A receber"), "na fatura também");
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.avaliar(() => document.querySelector("#gDono").value), "p:__div", "a compra do __div abre com a pessoa, não com a divisão");
    certo(!(await p.visivel("#gPartes")), "a divisão não devia abrir");
    await fecharFolhaT(p);
    // dividir com um nome que tem aspas
    await lancarCompra(p, "D", "40"); await escolher(p, "#gDono", "__div");
    await marcar(p, '#gPartes input[data-parte=""]'); await p.avaliar(() => { const i = [...document.querySelectorAll("#gPartes input[data-parte]")].find((x) => x.dataset.parte.startsWith("Zé")); i.checked = true; i.dispatchEvent(new Event("change", { bubbles: true })); });
    await enviar(p, "#fGasto");
    igual(canon((await guardado(p)).compras[3].partes), canon([{ p: "", v: 20 }, { p: 'Zé "Aspas"]', v: 20 }]), "partes com nome de aspas");
    // "Minha" não vira pessoa
    await p.digitar("#pNovo", "minha"); await enviar(p, "#fPessoa");
    certo(!(await guardado(p)).pessoas.some((x) => x.nome.toLowerCase() === "minha"), "Minha não pode ser nome de pessoa");
  },
  "Pessoas (revisão): mudar só a cor não renomeia; juntar confirma o destino; Recebi tudo pede dois toques": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }, { nome: "Leo", cor: "#8FB8F5" }, { nome: "Bia", cor: "#8FD3B4" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 1, inicio: cur, dono: "Ana  Maria" }] });
    await p.clicar('[data-act="p-edit"][data-p="Ana  Maria"]'); await p.clicar('[data-act="p-cor"][data-cor="#F2A48A"]'); await p.clicar('[data-act="p-salvar"]');
    let s = await guardado(p);
    igual(s.compras[0].dono, "Ana  Maria", "só a cor mudou: o nome fica"); certo(s.pessoas.some((x) => x.nome === "Ana  Maria" && x.cor === "#F2A48A"), "cor salva: " + JSON.stringify(s.pessoas));
    // armado para juntar com Ana, mas o nome muda para Leo: pede confirmação de novo
    await p.clicar('[data-act="p-edit"][data-p="Bia"]'); await p.digitar("#pNome", "Ana"); await p.clicar('[data-act="p-salvar"]');
    await p.digitar("#pNome", "Leo"); await p.clicar('[data-act="p-salvar"]');
    certo((await guardado(p)).pessoas.some((x) => x.nome === "Bia"), "trocar o destino pede o segundo toque de novo");
    await p.clicar('[data-act="p-cancel"]');
    // Recebi tudo
    await p.clicar('[data-act="p-tudo"][data-p="Ana  Maria"]');
    certo(!((await guardado(p)).recebidos[cur] || {})["Ana  Maria"], "Recebi tudo pede um segundo toque");
    await p.clicar('[data-act="p-tudo"][data-p="Ana  Maria"]');
    igual((await guardado(p)).recebidos[cur]["Ana  Maria"], true, "Recebi tudo marcou");
  },
  "Pessoas (revisão): renomear durante a edição de uma compra mantém a pessoa escolhida": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Bia", cor: "#8FD3B4" }, { nome: "Ana", cor: "#C9A6F5" }], compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 1, inicio: cur, dono: "Bia" }] });
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    await escolher(p, "#dvPessoa", "p:Bia");
    await p.clicar('[data-act="p-edit"][data-p="Bia"]'); await p.digitar("#pNome", "Beatriz"); await p.clicar('[data-act="p-salvar"]');
    igual(await p.avaliar(() => document.querySelector("#gDono").value), "p:Beatriz", "De quem é segue o nome novo");
    igual(await p.avaliar(() => document.querySelector("#dvPessoa").value), "p:Beatriz", "Quem te deve segue o nome novo");
  },
  "Pessoas (revisão): Enter em Outra pessoa inclui na divisão sem salvar; valores digitados ficam": async (p) => {
    await comPessoas(p, { pessoas: [{ nome: "Leo", cor: "#8FB8F5" }] });
    await lancarCompra(p, "Pizza", "90"); await escolher(p, "#gDono", "__div");
    await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Leo"]');
    await p.digitar('#gPartes input[data-parte-v=""]', "30"); await p.digitar('#gPartes input[data-parte-v="Leo"]', "60");
    await p.digitar("#gParteNova", "Ana");
    await p.avaliar(() => { const i = document.querySelector("#gParteNova"); const e = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }); if (i.dispatchEvent(e)) i.form.requestSubmit(); });
    await p.espera(150);
    igual((await guardado(p)).compras.length, 0, "Enter em Outra pessoa não salva a compra");
    certo(await p.avaliar(() => document.querySelector('#gPartes input[data-parte="Ana"]').checked), "Ana entrou marcada");
    igual(await p.avaliar(() => document.querySelector('#gPartes input[data-parte-v=""]').value + "|" + document.querySelector('#gPartes input[data-parte-v="Leo"]').value), "30|60", "os valores digitados ficam");
  },
  "Pessoas (revisão): editar compra dividida, trocar para assinatura e apagar a compra que estava em edição": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Ana", cor: "#C9A6F5" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Mercado", valorParcela: 20, parcelas: 2, inicio: cur, caixinha: "a", dono: "", partes: [{ p: "", v: 8 }, { p: "Ana", v: 12 }], ex: true },
        { id: "c2", cartao: "k1", desc: "Rep", valorParcela: 10, parcelas: 1, inicio: cur, dono: "", partes: [{ p: "Ana", v: 4 }, { p: "Ana", v: 6 }] }] });
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual((await partesNaTela(p)).join("|"), "8|12", "as partes da compra voltam ao formulário");
    await marcar(p, "#gAss"); await enviar(p, "#fGasto");
    let s = await guardado(p); const c = s.compras[0];
    igual([c.parcelas, c.valorParcela, "ex" in c].join("|"), "0|20|false", "virou assinatura, sem a marca de exemplo");
    igual(canon(c.partes), canon([{ p: "", v: 8 }, { p: "Ana", v: 12 }]), "as partes ficam");
    // parte repetida (de backup) soma ao editar
    await verCompraT(p, "c2"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual((await partesNaTela(p)).join("|"), "10", "partes repetidas da mesma pessoa somam");
    // 2.4: a folha da compra não abre por cima da edição. Sai da edição pelo voltar (o passo herdado), apaga pela folha da compra:
    // a compra some e a próxima folha de lançar abre limpa, sem a compra apagada em edição
    await p.avaliar(() => window.__cx.voltarUmPasso()); await p.espera(300);
    igual(await p.avaliar(() => document.querySelector("#folhaGasto").hidden), true, "o voltar fecha a edição");
    await verCompraT(p, "c2");
    await p.clicar('#folhaCompra [data-act="del-compra"]'); await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual((await guardado(p)).compras.some((x) => x.id === "c2"), false, "a compra foi apagada");
    await p.clicar("#fab");
    igual(await p.avaliar(() => [window.__cx.UI.editC, document.querySelector("#gBtn").textContent.trim(), document.querySelector("#gDesc").value, document.querySelector("#gValor").value, document.querySelector("#gPartes").hidden].join("|")), "|Lançar|||true", "a folha de lançar abre limpa, sem a compra apagada");
  },
  "Pessoas (revisão): partes que não somam a parcela não mudam o total da fatura": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { compras: [{ id: "c1", cartao: "k1", desc: "Torta", valorParcela: 20, parcelas: 1, inicio: cur, dono: "", partes: [{ p: "", v: 0 }, { p: "Ana", v: 10 }] }] });
    certo((await p.texto("#cartResumo")).includes("20,00"), "o total da fatura é a parcela: " + await p.texto("#cartResumo"));
  },
  "Pessoas: seção e divisão cabem no celular estreito e no PC (prints)": async (p) => {
    const cur = mesAtual();
    await comPessoas(p, { pessoas: [{ nome: "Ana Beatriz de Souza Lima", cor: "#C9A6F5" }, { nome: "Leo", cor: "#8FD3B4" }],
      compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 3, inicio: cur, dono: "Leo" },
        { id: "c2", cartao: "k1", desc: "Mercado do mês com descrição comprida", valorParcela: 300, parcelas: 1, inicio: cur, dono: "", partes: [{ p: "", v: 100 }, { p: "Ana Beatriz de Souza Lima", v: 100 }, { p: "Leo", v: 100 }] }],
      dividas: [{ id: "d1", pessoa: "Ana Beatriz de Souza Lima", desc: "Pix do almoço", valor: 35.5, data: cur + "-02", recebido: false }, { id: "d2", pessoa: "Leo", desc: "Uber", valor: 18, data: cur + "-01", recebido: true }] });
    for (const [w, h] of [[320, 640], [360, 780], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("cartao");
      await p.avaliar(() => { document.querySelector("#dPessoas").open = true; });
      await lancarCompra(p, "Pizza", "90"); await escolher(p, "#gDono", "__div");
      await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Leo"]');
      const sobra = await p.avaliar(() => document.documentElement.scrollWidth - window.innerWidth);
      certo(sobra <= 0, `o Cartão passa ${sobra}px da largura em ${w}px`);
      await p.print(`40-pessoas-divisao-${w}`); await fecharFolhaT(p);
      await p.avaliar(() => document.querySelector("#dPessoas").scrollIntoView()); await p.print(`41-pessoas-secao-${w}`);
      await p.clicar('[data-act="p-edit"][data-p="Leo"]'); await p.print(`42-pessoas-editar-${w}`);
      const sobra2 = await p.avaliar(() => document.documentElement.scrollWidth - window.innerWidth);
      certo(sobra2 <= 0, `a edição de pessoa passa ${sobra2}px da largura em ${w}px`);
    }
  },
  "Tela do PIN respeita as barras do sistema em cima e embaixo": async (p) => {
    await p.avaliar(() => { const r = document.documentElement; r.style.setProperty("--safe-area-inset-top", "30px"); r.style.setProperty("--safe-area-inset-bottom", "20px"); r.setAttribute("data-trava", ""); });
    igual(await p.avaliar(() => { const c = getComputedStyle(document.querySelector("#trava")); return c.paddingTop + "|" + c.paddingBottom + "|" + c.paddingLeft; }), "54px|44px|24px", "recuo da tela do PIN (24 px mais a barra)");
    for (const tema of ["noite", "dia"]) {
      await p.avaliar((tema) => { localStorage.setItem("caixinhas-orologia-tema", JSON.stringify({ atual: tema, meus: [] })); window.TemaCx.aplicar(window.TemaCx.porId(tema)); }, tema);
      for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) { await p.tamanho(w, h); await p.espera(150); await p.print(`30-pin-recuos-${tema}-${w}`); }
    }
  },
  "Nenhuma tela passa da largura": async (p) => {
    await comExemplo(p);
    const TELAS = ["inicio", "mes", "graficos", "cartao", "metas", "calc", "ajustes", "ajustes/caixinhas", "ajustes/dados", "guia", "apoie"];
    for (const [w, h] of [[320, 640], [844, 390], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar();
      for (const t of TELAS) {
        await p.aba(t);
        const sobra = await p.avaliar(() => document.documentElement.scrollWidth - window.innerWidth);
        certo(sobra <= 0, `a aba ${t} passa ${sobra}px da largura em ${w}px`);
      }
      await p.aba("inicio"); await p.clicar(w >= 900 ? "#ladoLancar" : "#fab");
      const sobra = await p.avaliar(() => { const c = document.querySelector(".folha-caixa"); return c.scrollWidth - c.clientWidth; });
      certo(sobra <= 0, `a folha passa ${sobra}px da largura em ${w}px`);
      await p.clicar('.folha-topo [data-act="folha-fechar"]');
    }
    // em tela estreita o "Salvo no aparelho" some só da vista: o leitor de tela continua ouvindo
    await p.tamanho(320, 640); await p.recarregar();
    const sync = await p.avaliar(() => { const e = document.querySelector("#syncTxt"), r = e.getBoundingClientRect(), c = getComputedStyle(e); return { display: c.display, w: r.width, vis: c.visibility }; });
    certo(sync.display !== "none" && sync.vis !== "hidden" && sync.w <= 1, "o texto do aviso devia ficar só fora da vista em 320 px: " + JSON.stringify(sync));
    // no PC, Mês, Cartão e Metas usam duas colunas (a lista ao lado do resumo; 2.4: no Mês, as ferramentas ao lado do resumo, e a lista em Lançamentos)
    await p.tamanho(1280, 800); await p.recarregar();
    for (const [t, a, b] of [["mes", "#mesResumo", "#dEnt"], ["cartao", "#cartResumo", "#cartMais"], ["metas", "#metasResumo", "#dMeta"]]) {
      await p.aba(t);
      const r = await p.avaliar((a, b) => { const x = document.querySelector(a).getBoundingClientRect(), y = document.querySelector(b).getBoundingClientRect(); return { aL: Math.round(x.left), bL: Math.round(y.left), aT: Math.round(x.top), bT: Math.round(y.top) }; }, a, b);
      certo(r.bL - r.aL > 250, `no PC ${t} devia ter duas colunas (${a} à esquerda, ${b} à direita): ` + JSON.stringify(r));
    }
  },
};

/* ---------- 2.2: contas do mês ---------- */
// fixa o "hoje" da página (ao meio-dia): new Date() e Date.now() sem argumento devolvem essa data; depois recarrega
const fixarHoje = async (p, iso) => {
  await p.injetar(`(() => { const R = Date, [y, m, d] = ${JSON.stringify(iso)}.split("-").map(Number), T = new R(y, m - 1, d, 12).getTime();
    class D extends R { constructor(...a) { if (a.length) super(...a); else super(T); } static now() { return T; } } window.Date = D; })();`);
  await p.recarregar();
};
const LAZER = { caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }], limitesPadrao: { lazer: 500 } };
const COMPRA22 = (extra = {}) => Object.assign({ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 100, parcelas: 3, inicio: "2027-03", caixinha: "lazer", partes: [{ p: "", v: 60 }, { p: "Ana", v: 40 }] }, extra);
// vai ao mês k na aba Mês (a partir do mês de hoje) e lê o gasto e a sobra da caixinha Lazer, como a pessoa vê
const gastoDe = async (p, k, cx = "lazer") => {
  await p.aba("mes"); await p.clicar('#v-mes [data-act="mes-hoje"]');
  const hoje = await p.avaliar(() => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); }), [y, m] = k.split("-").map(Number), dif = y * 12 + (m - 1) - hoje;
  for (let i = 0; i < Math.abs(dif); i++) await p.clicar('#v-mes [data-act="' + (dif > 0 ? "mes-next" : "mes-prev") + '"]');
  const n = (s) => Number(s.replace(/[^\d,]/g, "").replace(",", "."));
  const g = n((await p.texto('#mesBoxes .box[data-cx="' + cx + '"] small')).split(" de ")[0]), s = n(await p.texto('#mesBoxes .box[data-cx="' + cx + '"] .left'));
  return [g, s];
};
Object.assign(TESTES, {
  "2.2: a parcela pesa na caixinha no mês da fatura": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22()] }, LAZER));
    for (const [k, g] of [["2027-03", 60], ["2027-04", 60], ["2027-05", 60], ["2027-06", 0]]) igual((await gastoDe(p, k))[0], g, "gasto de Lazer em " + k);
    igual((await gastoDe(p, "2027-03"))[1], 440, "sobra de março (limite 500 menos a sua parte, 60)");
    // o "sobram" do Início também cai a sua parte (60): sem a compra, seria o limite inteiro
    await p.aba("inicio");
    igual(await p.texto("#inSobra"), "R$ 440,00", "o sobram do Início com a parcela");
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.compras = []; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar(); await p.aba("inicio");
    igual(await p.texto("#inSobra"), "R$ 500,00", "sem a compra o sobram volta ao limite");
  },
  "2.2: antes do mês de corte as parcelas não pesam": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ inicio: "2027-01" })] }, LAZER));
    igual(JSON.stringify(await gastoDe(p, "2027-01")), JSON.stringify([0, 500]), "janeiro");
    igual(JSON.stringify(await gastoDe(p, "2027-02")), JSON.stringify([0, 500]), "fevereiro");
    igual((await gastoDe(p, "2027-03"))[0], 60, "março (a 3ª parcela, depois do corte) pesa");
  },
  "2.2: compra sem caixinha não pesa": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const sem = COMPRA22(); delete sem.caixinha;
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [sem] }, LAZER));
    igual(JSON.stringify(await gastoDe(p, "2027-03")), JSON.stringify([0, 500]), "março sem caixinha na compra");
  },
  "2.2: backup adulterado nos campos novos": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const contas = JSON.parse('{"f:a":{"pago":5},"c:k1":{"pago":"2027-03-10","valor":-3},"f:b":{"pago":false},"x:z":{"pago":"2027-03-10"},"__proto__":{"pago":"2027-03-10"}}');
    const mal = { onboarded: true, guiaVisto: true, ...LAZER, cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }],
      compras: [COMPRA22({ caixinha: 7, data: "x" }), COMPRA22({ id: "c2", caixinha: "nao-existe" })], cartaoNoPlanoDesde: "ontem", avisoContas: 7, meses: { "2027-03": { gastos: [], contas } },
      arrumarVisto: [1, "c1", null, { a: 1 }] };
    await importarBackup(p, mal);
    const s = await guardado(p), c = s.compras[0], m = s.meses["2027-03"];
    certo(!("caixinha" in c), "caixinha que não é texto devia sair");
    igual(s.compras[1].caixinha, "nao-existe", "caixinha apagada fica na compra, como nos gastos (senão a compra para de pesar sem aviso)");
    igual(JSON.stringify(s.arrumarVisto), JSON.stringify(["c1"]), "arrumarVisto fica só com textos");
    await importarBackup(p, { ...mal, arrumarVisto: "c1" });
    certo(!("arrumarVisto" in (await guardado(p))), "arrumarVisto que não é lista devia sair");
    certo(!("data" in c), "data inválida devia sair");
    certo(/^\d{4}-\d{2}$/.test(s.cartaoNoPlanoDesde) && s.cartaoNoPlanoDesde === "2027-03", "o mês de corte inválido devia virar o mês de hoje: " + s.cartaoNoPlanoDesde);
    certo(!("avisoContas" in s), "avisoContas inválido devia sair");
    igual(JSON.stringify(Object.keys(m.contas).sort()), JSON.stringify(["c:k1", "f:b"]), "marcas que sobram");
    igual(JSON.stringify(m.contas["c:k1"]), JSON.stringify({ pago: "2027-03-10" }), "valor negativo sai, a marca fica");
    igual(JSON.stringify(m.contas["f:b"]), JSON.stringify({ pago: false }), "marca de atrasada");
    // dados bons passam intactos
    await importarBackup(p, { ...mal, compras: [COMPRA22({ data: "2027-03-02" })], cartaoNoPlanoDesde: "2027-02", avisoContas: "2027-03-09", meses: { "2027-03": { gastos: [], contas: { "f:a": { pago: "2027-03-05", valor: 12.5 } } } } });
    const b = await guardado(p);
    igual(JSON.stringify(b.compras[0].caixinha) + b.compras[0].data + b.cartaoNoPlanoDesde + b.avisoContas, '"lazer"2027-03-022027-022027-03-09', "campos bons");
    igual(JSON.stringify(b.meses["2027-03"].contas), JSON.stringify({ "f:a": { pago: "2027-03-05", valor: 12.5 } }), "marca boa");
  },
  "2.2: backup da 2.1 abre igual": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const velho = { onboarded: true, guiaVisto: true, ...LAZER, cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }],
      compras: [{ id: "c1", cartao: "k1", desc: "Fone", valorParcela: 100, parcelas: 3, inicio: "2027-03", dono: "" }],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 50, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02" }] } } };
    await p.avaliar((e) => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(e)), velho);
    await p.recarregar();
    igual(JSON.stringify(await gastoDe(p, "2027-03")), JSON.stringify([50, 450]), "sobra como na 2.1");
    igual((await guardado(p)).cartaoNoPlanoDesde, "2027-03", "a primeira abertura da 2.2 grava o mês de corte");
    await fixarHoje(p, "2027-06-10"); // outro mês depois: o corte não anda
    igual((await guardado(p)).cartaoNoPlanoDesde, "2027-03", "o mês de corte fica");
    await importarBackup(p, velho);
    igual(JSON.stringify(await gastoDe(p, "2027-03")), JSON.stringify([50, 450]), "sobra depois de importar um backup da 2.1");
  },
  "2.2: Crédito na folha vira compra no cartão": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03" }, LAZER));
    await p.clicar("#fab");
    igual(await p.visivel("#gCred"), false, "o grupo do cartão só aparece em Crédito");
    await p.digitar("#gValor", "300"); await p.digitar("#gDesc", "Presente");
    await escolher(p, "#gForma", "Crédito");
    certo(await p.visivel("#gCred"), "em Crédito, com cartão, o grupo do cartão devia aparecer");
    igual(await p.avaliar(() => document.querySelector("#gCartao").value), "k1", "um cartão só já vem escolhido");
    await escolher(p, "#gTipo", "total"); await p.digitar("#gParc", "3");
    igual(await p.avaliar(() => document.querySelector("#gFatura").value), "2027-04", "a fatura calculada");
    const prev = await p.texto("#gPrev");
    certo(prev.includes("Cabe em Lazer de abril de 2027") && prev.includes("400,00"), "o aviso devia olhar a fatura de abril (500 menos 100): " + prev);
    await enviar(p, "#fGasto");
    const s = await guardado(p);
    igual(s.compras.length, 1, "uma compra no cartão");
    const c = s.compras[0];
    igual([c.cartao, c.desc, c.valorParcela, c.parcelas, c.inicio, c.caixinha, c.data, c.dono].join("|"), ["k1", "Presente", 100, 3, "2027-04", "lazer", "2027-03-10", ""].join("|"), "a compra gravada");
    certo(typeof c.id === "string" && c.id && typeof c.criado === "number", "id e criado");
    certo(!Object.values(s.meses || {}).some((m) => (m.gastos || []).length), "não grava gasto: a compra não pode contar duas vezes");
    certo(!(await p.visivel("#folhaGasto")), "a folha fecha ao salvar");
    igual((await gastoDe(p, "2027-04"))[0], 100, "a parcela pesa em Lazer de abril");
    igual((await gastoDe(p, "2027-06"))[0], 100, "e em junho (3ª parcela)");
    igual((await gastoDe(p, "2027-07"))[0], 0, "e não em julho");
    // a folha volta limpa para o próximo lançamento
    await p.clicar("#fab");
    igual(await p.avaliar(() => document.querySelector("#gParc").value + "|" + document.querySelector("#gTipo").value + "|" + document.querySelector("#gAss").checked + "|" + document.querySelector("#gDono").value), "1|total|false|", "campos do cartão limpos");
  },
  "2.2: compra no dia do fechamento cai na fatura seguinte": async (p) => {
    await fixarHoje(p, "2027-03-03");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", cartoes: [{ id: "k1", nome: "Nubank", fecha: 3, vence: 10 }] }, LAZER));
    await p.clicar("#fab");
    await p.digitar("#gValor", "50"); await p.digitar("#gDesc", "Jogo"); await escolher(p, "#gForma", "Crédito");
    igual(await p.avaliar(() => document.querySelector("#gData").value), "2027-03-03", "hoje é o dia do fechamento");
    igual(await p.avaliar(() => document.querySelector("#gFatura").value), "2027-04", "a fatura é a do mês seguinte");
    const prev = await p.texto("#gPrev");
    certo(prev.includes("abril de 2027") && !prev.includes("março"), "o aviso devia dizer o mês seguinte: " + prev);
    await escolher(p, "#gData", "2027-03-02");
    igual(await p.avaliar(() => document.querySelector("#gFatura").value), "2027-03", "um dia antes do fechamento ainda cai na fatura do mês");
    await escolher(p, "#gData", "2027-03-03");
    await enviar(p, "#fGasto");
    igual((await guardado(p)).compras[0].inicio, "2027-04", "a compra grava a fatura seguinte");
  },
  "2.2: editar a compra muda todos os meses": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, { cartaoNoPlanoDesde: "2027-03", caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "casa", nome: "Casa", cor: "#9C9BF5" }], limitesPadrao: { lazer: 500, casa: 500 },
      compras: [COMPRA22({ partes: undefined, data: "2027-03-02" })] });
    for (const [k, g] of [["2027-03", 100], ["2027-04", 100], ["2027-05", 100]]) { igual((await gastoDe(p, k))[0], g, "antes: Lazer em " + k); igual((await gastoDe(p, k, "casa"))[0], 0, "antes: Casa em " + k); }
    await p.aba("cartao");
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.avaliar(() => document.querySelector("#gValor").value + "|" + document.querySelector("#gParc").value + "|" + document.querySelector("#gFatura").value + "|" + document.querySelector('input[name="gCx"]:checked').value), "100|3|2027-03|lazer", "a folha abre com a compra");
    await marcar(p, 'input[name="gCx"][value="casa"]'); await p.digitar("#gParc", "2");
    const prev = await p.texto("#gPrev");
    certo(prev.includes("Cabe em Casa de março de 2027") && prev.includes("400,00"), "o aviso olha a caixinha nova: " + prev);
    await enviar(p, "#fGasto");
    const s = await guardado(p);
    igual(s.compras.length, 1, "editar não cria outra compra");
    igual([s.compras[0].id, s.compras[0].caixinha, s.compras[0].parcelas, s.compras[0].valorParcela, s.compras[0].inicio, s.compras[0].criado].join("|"), ["c1", "casa", 2, 100, "2027-03", undefined].join("|"), "a compra editada");
    for (const [k, l, c] of [["2027-03", 0, 100], ["2027-04", 0, 100], ["2027-05", 0, 0]]) { igual((await gastoDe(p, k))[0], l, "depois: Lazer em " + k); igual((await gastoDe(p, k, "casa"))[0], c, "depois: Casa em " + k); }
  },
  "2.2: Crédito sem cartão continua gasto comum": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", cartoes: [] }, LAZER));
    await p.clicar("#fab");
    await p.digitar("#gValor", "40"); await p.digitar("#gDesc", "Jogo"); await escolher(p, "#gForma", "Crédito");
    certo(!(await p.visivel("#gCred")), "sem cartão o grupo do cartão não aparece");
    const dica = await p.texto("#gDica");
    certo(dica.includes("Cadastre um cartão para ir à fatura"), "devia mostrar a dica: " + dica);
    await escolher(p, "#gForma", "Pix"); certo(!(await p.visivel("#gDica")), "a dica só vale em Crédito");
    await escolher(p, "#gForma", "Crédito");
    await enviar(p, "#fGasto");
    const s = await guardado(p), gs = (s.meses["2027-03"] || {}).gastos || [];
    igual(s.compras.length, 0, "nenhuma compra");
    igual(gs.length + "|" + gs[0].forma + "|" + gs[0].valor + "|" + gs[0].caixinha, "1|Crédito|40|lazer", "gasto comum no crédito");
    igual((await gastoDe(p, "2027-03"))[0], 40, "pesa na caixinha do mês do gasto");
  },
  "2.2: dividida no crédito": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }] }, LAZER));
    await p.clicar("#fab");
    await p.digitar("#gValor", "100"); await p.digitar("#gDesc", "Jantar"); await escolher(p, "#gForma", "Crédito");
    await escolher(p, "#gDono", "__div");
    certo(await p.visivel("#gPartes"), "as partes aparecem");
    await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Ana"]');
    await p.digitar('#gPartes input[data-parte-v=""]', "60"); await p.digitar('#gPartes input[data-parte-v="Ana"]', "40");
    const prev = await p.texto("#gPrev");
    certo(prev.includes("440,00"), "o aviso conta só a sua parte (60): " + prev);
    await enviar(p, "#fGasto");
    const s = await guardado(p), c = s.compras[0];
    igual(canon(c.partes), canon([{ p: "", v: 60 }, { p: "Ana", v: 40 }]), "partes 60/40");
    igual((await gastoDe(p, c.inicio))[0], 60, "a parte da Ana não pesa na caixinha");
    igual(c.dono, "", "dividida grava dono vazio");
  },
  "2.2: a folha em Crédito cabe no celular estreito e no PC (prints)": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana Beatriz de Souza Lima", cor: "#C9A6F5" }, { nome: "Leo", cor: "#8FD3B4" }],
      cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }, { id: "k2", nome: "Cartão do banco com nome comprido", fecha: 5, vence: 12 }] }, LAZER));
    for (const [w, h] of [[360, 780], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("cartao");
      await p.clicar("#fab"); await p.digitar("#gValor", "300"); await p.digitar("#gDesc", "Presente com descrição comprida para conferir"); await escolher(p, "#gForma", "Crédito"); await p.digitar("#gParc", "3");
      await p.print(`2-2-folha-credito-${w}`);
      const caixa = await p.avaliar(() => { const r = document.querySelector(".folha-caixa").getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), sw: document.querySelector(".folha-caixa").scrollWidth - document.querySelector(".folha-caixa").clientWidth, vw: innerWidth }; });
      certo(caixa.sw <= 0 && caixa.l >= 0 && caixa.r <= caixa.vw, `a folha estoura a largura em ${w}px: ` + JSON.stringify(caixa));
      await escolher(p, "#gDono", "__div"); await marcar(p, '#gPartes input[data-parte=""]'); await marcar(p, '#gPartes input[data-parte="Leo"]');
      await p.print(`2-2-folha-credito-dividida-${w}`);
      const sw2 = await p.avaliar(() => document.querySelector(".folha-caixa").scrollWidth - document.querySelector(".folha-caixa").clientWidth);
      certo(sw2 <= 0, `a folha dividida estoura a largura em ${w}px: ${sw2}`);
    }
  },
  "2.2: editar compra sem caixinha pede a caixinha": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const sem = COMPRA22({ partes: undefined }); delete sem.caixinha;
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [sem] }, LAZER));
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.avaliar(() => document.querySelectorAll('input[name="gCx"]:checked').length), 0, "nenhuma caixinha devia vir marcada");
    const prev = await p.texto("#gPrev");
    certo(!prev.includes("Cabe em") && prev.includes("escolha uma"), "o aviso não devia dizer Cabe: " + prev);
    const antes = canon((await guardado(p)).compras);
    await escolher(p, "#gDono", "p:Ana"); await enviar(p, "#fGasto");
    certo(await p.visivel("#folhaGasto"), "a folha devia ficar aberta");
    certo((await p.texto("#toast")).includes("Escolha a caixinha"), "devia recusar: " + await p.texto("#toast"));
    igual(canon((await guardado(p)).compras), antes, "nada devia mudar no estado");
    await marcar(p, 'input[name="gCx"][value="lazer"]'); await enviar(p, "#fGasto");
    const c = (await guardado(p)).compras[0];
    igual(c.caixinha + "|" + c.dono + "|" + (await guardado(p)).compras.length, "lazer|Ana|1", "salvou com a caixinha escolhida");
  },
  "2.2: atualizar da 2.1 não perde compra": async (p) => {
    await fixarHoje(p, "2027-03-10");
    // compras como a 2.1 gravava (com o #fCompra): parcelada, assinatura com e sem fim, dividida, de outra pessoa, exemplo
    const compras = [
      { id: "c1", cartao: "k1", desc: "Fone", valorParcela: 100, parcelas: 3, inicio: "2027-03", dono: "", criado: 11 },
      { id: "c2", cartao: "k1", desc: "Streaming", valorParcela: 30, parcelas: 0, inicio: "2027-01", dono: "", criado: 12 },
      { id: "c3", cartao: "k1", desc: "Revista", valorParcela: 20, parcelas: 0, inicio: "2026-10", dono: "", fim: "2027-02", criado: 13 },
      { id: "c4", cartao: "k1", desc: "Mercado", valorParcela: 50, parcelas: 2, inicio: "2027-04", dono: "", partes: [{ p: "", v: 20 }, { p: "Ana", v: 30 }], criado: 14 },
      { id: "c5", cartao: "k1", desc: "Livro da Ana", valorParcela: 40, parcelas: 1, inicio: "2027-03", dono: "Ana", criado: 15 },
      { id: "c6", cartao: "k1", desc: "Exemplo", valorParcela: 10, parcelas: 1, inicio: "2027-03", dono: "", ex: true, criado: 16 },
    ];
    const velho = { onboarded: true, guiaVisto: true, ...LAZER, pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }], compras };
    await p.avaliar((e) => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(e)), velho);
    await p.recarregar();
    const depois = (await guardado(p)).compras;
    igual(depois.length, compras.length, "quantidade de compras");
    for (const c of compras) { const d = depois.find((x) => x.id === c.id); certo(d, "sumiu a compra " + c.id); igual(canon(d), canon(c), "a compra " + c.id + " mudou ao abrir na 2.2"); }
    // e continua igual depois de abrir e salvar uma compra pela folha, sem tocar nas outras
    await p.aba("cartao"); await verCompraT(p, "c4"); await p.clicar('#folhaCompra [data-act="compra-edit"]'); await marcar(p, 'input[name="gCx"][value="lazer"]'); await enviar(p, "#fGasto");
    const fim = (await guardado(p)).compras;
    for (const c of compras.filter((x) => x.id !== "c4")) igual(canon(fim.find((x) => x.id === c.id)), canon(c), "a compra " + c.id + " mudou sem ser editada");
    const c4 = fim.find((x) => x.id === "c4");
    igual(canon(c4.partes) + c4.dono + c4.valorParcela + c4.parcelas + c4.criado, canon(compras[3].partes) + "" + 50 + 2 + 14, "a compra editada guarda partes, valor, parcelas e criado");
  },
  "2.2: a 2.1 lê um backup da 2.2": async (p) => {
    const arq = join(RAIZ, "testes", "tmp-versao-2-1.html");
    const env = { ...process.env }; for (const v of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"]) delete env[v];
    const r = spawnSync("git", ["show", "387045a:index.html"], { cwd: RAIZ, env, maxBuffer: 64 * 1024 * 1024 });
    certo(r.status === 0, "git show 387045a:index.html falhou (o commit da 2.1 precisa existir; no CI, checkout com fetch-depth: 0): " + String(r.stderr));
    certo(/const VERSION = '2\.1\.\d+'/.test(String(r.stdout)), "o arquivo extraído devia ser a 2.1");
    await writeFile(arq, r.stdout);
    try {
      await p.avaliar(() => { location.href = "/testes/tmp-versao-2-1.html"; }); await p.espera(700);
      certo(await p.ate(() => location.pathname.endsWith("tmp-versao-2-1.html") && document.readyState === "complete" && !!window.TemaCx), "a 2.1 não abriu");
      certo(await p.avaliar(() => !!document.querySelector("#fCompra")), "a página devia ser a 2.1 (tem o formulário #fCompra, que a 2.2 tira)");
      const bkp = { onboarded: true, guiaVisto: true, ...LAZER, cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }],
        compras: [COMPRA22({ data: "2027-03-02" })], cartaoNoPlanoDesde: "2027-03", avisoContas: "2027-03-09",
        arrumarVisto: ["c9"], meses: { "2027-03": { gastos: [], contas: { "f:a": { pago: "2027-03-05" }, "c:k1": { pago: "2027-03-10", valor: 100 } } } } };
      await importarBackup(p, bkp);
      const s = await guardado(p);
      igual(s.compras.length, 1, "a compra veio");
      igual(s.compras[0].caixinha, "lazer", "a caixinha sobrevive à ida e volta");
      igual(canon(s.meses["2027-03"].contas), canon(bkp.meses["2027-03"].contas), "a 2.1 guarda as marcas de pagamento");
      igual(s.cartaoNoPlanoDesde + "|" + s.avisoContas + "|" + JSON.stringify(s.arrumarVisto), '2027-03|2027-03-09|["c9"]', "a 2.1 guarda os campos novos");
      igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
      // ida e volta: o backup que a 2.1 exporta abre na 2.2 com tudo
      await p.avaliar(() => { const o = URL.createObjectURL; window.__blobs = []; URL.createObjectURL = (b) => { window.__blobs.push(b); return o.call(URL, b); }; HTMLAnchorElement.prototype.click = function () {}; });
      await p.aba("ajustes/dados"); await p.avaliar(() => { const b = document.querySelector('[data-act="exp"]'); if (b) b.click(); }); await p.espera(300);
      const txt = await p.avaliar(async () => { const b = (window.__blobs || []).pop(); return b ? await b.text() : null; });
      certo(txt && txt.includes("caixinha"), "a 2.1 devia exportar o backup");
      await p.avaliar(() => { location.href = "/index.html"; }); await p.espera(700);
      certo(await p.ate(() => location.pathname.endsWith("/index.html") && document.readyState === "complete" && !!window.TemaCx), "a 2.2 não abriu de novo");
      await importarBackup(p, txt);
      const v = await guardado(p);
      igual(v.compras[0].caixinha + "|" + v.cartaoNoPlanoDesde + "|" + v.avisoContas + "|" + JSON.stringify(v.arrumarVisto), 'lazer|2027-03|2027-03-09|["c9"]', "a 2.2 lê o que a 2.1 exportou");
      igual(canon(v.meses["2027-03"].contas), canon(bkp.meses["2027-03"].contas), "as marcas voltam iguais");
    } finally { await rm(arq, { force: true }); }
  },
  "2.2: parcela aparece no Mês e na busca": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22()],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 40, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02" }] } } }, LAZER));
    await p.aba("mes"); await abrirLancT(p);
    let lista = await p.texto("#mesLista");
    certo(lista.includes("Fone · parcela 1/3") && lista.includes("Cinema"), "o Mês devia listar a parcela e o gasto: " + lista);
    certo(lista.includes("R$ 60,00"), "a parcela mostra a sua parte (60): " + lista);
    igual(await p.texto("#mesCount"), "2 lançamentos", "a contagem soma a parcela");
    await p.digitar("#fBusca", "Fone");
    lista = await p.texto("#mesLista");
    certo(lista.includes("Fone · parcela 1/3") && !lista.includes("Cinema"), "a busca por Fone acha só a parcela: " + lista);
    await p.digitar("#fBusca", "");
    await p.clicar("#fFiltros"); certo(await p.visivel("#fForma"), "a Forma à vista em Filtros"); // 2.4
    await escolher(p, "#fForma", "Crédito");
    lista = await p.texto("#mesLista");
    certo(lista.includes("Fone · parcela 1/3") && !lista.includes("Cinema"), "Forma=Crédito mostra a parcela: " + lista);
    await escolher(p, "#fForma", "Pix");
    certo(!(await p.texto("#mesLista")).includes("Fone"), "Forma=Pix não mostra a parcela");
    await escolher(p, "#fForma", "");
    // tocar na parcela abre a compra na folha
    await p.avaliar(() => document.querySelector('#mesLista [data-act="ed-parcela"]').click()); await p.espera(150);
    certo(await p.visivel("#folhaGasto"), "a folha devia abrir");
    igual(await p.texto("#gHead"), "Editar compra no cartão", "abre a compra");
    igual(await p.avaliar(() => document.querySelector("#gDesc").value), "Fone", "com a compra preenchida");
  },
  "2.2: CSV tem a parcela": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22()] }, LAZER));
    await p.aba("mes");
    await p.clicar('[data-act="csv-lista"]'); await p.espera(200);
    const lista = await p.avaliar(() => document.querySelector("#csvBoxLista textarea").value);
    certo(lista.split(/\r?\n/).includes("10/03/2027;Parcela;Fone · parcela 1/3;Lazer;Crédito;60,00;"), "a lista exportada: " + JSON.stringify(lista));
    await p.aba("ajustes/dados");
    await p.clicar('[data-act="csv-tudo"]'); await p.espera(200);
    const tudo = await p.avaliar(() => document.querySelector("#expBox textarea").value);
    certo(tudo.split(/\r?\n/).includes("10/03/2027;Parcela;Fone · parcela 1/3;Lazer;Crédito;60,00;"), "a planilha toda: " + JSON.stringify(tudo));
    certo(tudo.includes("10/04/2027;Parcela;Fone · parcela 2/3;"), "as outras parcelas também: " + JSON.stringify(tudo));
  },
  "2.2: calendário põe a parcela no dia do vencimento": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22()] }, LAZER));
    await p.aba("graficos");
    const dica = (n) => p.avaliar((n) => { const e = document.querySelector('#gDias .g-pt[data-dia="' + n + '"]'); return e ? e.getAttribute("data-dica").replace(/\s+/g, " ") + (e.hasAttribute("data-tem") ? "|tem" : "") : null; }, n);
    const d10 = await dica(10);
    certo(d10 && d10.includes("R$ 60,00") && d10.endsWith("|tem"), "o dia 10 devia mostrar a sua parte: " + d10);
    certo((await dica(9)).includes("nenhum gasto"), "o dia 9 fica vazio: " + await dica(9));
    // só com parcelas o mês não cai no convite a lançar
    certo(!(await p.visivel("#gConvite")) && (await p.visivel("#gDias")), "mês só com parcela mostra os gráficos");
  },
  "2.2: rosca e 6 meses batem com o resumo": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22()],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 40, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02" }] } } }, LAZER));
    await p.aba("mes");
    certo((await p.texto("#mesResumo .n-fatos")).includes("gasto R$ 100,00"), "o resumo: " + await p.texto("#mesResumo .n-fatos"));
    await p.aba("graficos");
    const leg = await p.avaliar(() => [...document.querySelectorAll("#gRosca .n-legenda li")].map((li) => li.textContent.replace(/\s+/g, " ").trim()));
    certo(leg.length === 1 && leg[0].includes("Lazer") && leg[0].includes("R$ 100,00"), "rosca: " + leg.join(" | "));
    const seis = await p.avaliar(() => document.querySelector("#gSeis .g-pt:last-child").getAttribute("data-dica").replace(/\s+/g, " "));
    certo(seis.includes("R$ 100,00"), "6 meses (março): " + seis);
    const formas = await p.avaliar(() => [...document.querySelectorAll("#gFormas .g-pt")].map((e) => e.getAttribute("data-dica").replace(/\s+/g, " ")));
    certo(formas.some((t) => t.startsWith("Crédito") && t.includes("R$ 60,00")) && formas.some((t) => t.startsWith("Pix") && t.includes("R$ 40,00")), "formas: " + formas.join(" | "));
    // abril: só a parcela, sem gasto lançado; os gráficos seguem o resumo
    await p.clicar('#v-mes [data-act="mes-next"]');
    const leg4 = await p.avaliar(() => [...document.querySelectorAll("#gRosca .n-legenda li")].map((li) => li.textContent.replace(/\s+/g, " ").trim()));
    certo(leg4.length === 1 && leg4[0].includes("R$ 60,00"), "rosca de abril: " + leg4.join(" | "));
    const seis4 = await p.avaliar(() => document.querySelector("#gSeis .g-pt:last-child").getAttribute("data-dica").replace(/\s+/g, " "));
    certo(seis4.includes("R$ 60,00"), "6 meses (abril): " + seis4);
  },
});

/* 2.2 (tarefa 4): contas do mês, lidas pelo gancho de teste window.__cx (só leitura/gravação das marcas) */
const FIXO22 = (extra = {}) => Object.assign({ id: "f1", desc: "Aluguel", valor: 1000, caixinha: "a", forma: "Pix", dia: 5, desde: "2027-01", pulados: [] }, extra);
const contasDe = (p, k = "2027-03") => p.avaliar((k) => JSON.parse(JSON.stringify(window.__cx.contasDoMes(k))), k);
const baseContas = (extra = {}) => Object.assign({ cartaoNoPlanoDesde: "2027-03", fixos: [FIXO22()], compras: [COMPRA22()] }, extra);
const doTipo = (l, id) => l.find((c) => c.id === id);
Object.assign(TESTES, {
  "2.2: conta vencida sem marca é considerada paga": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas());
    const l = await contasDe(p), al = doTipo(l, "f:f1"), ft = doTipo(l, "c:k1");
    igual(al.estado, "considerada", "Aluguel venceu dia 5"); igual(al.pagoEm, "2027-03-05", "pagoEm"); igual(al.vence, "2027-03-05", "vence");
    igual(ft.estado, "apagar", "a fatura vence dia 10"); igual(ft.valor, 100, "valor da fatura"); igual(ft.pagoEm, null, "fatura sem pagoEm");
    igual(JSON.stringify(l.map((c) => c.vence)), JSON.stringify(["2027-03-05", "2027-03-10"]), "ordem por vencimento");
  },
  "2.2: ainda não paguei vira atrasada": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas());
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "f:f1", { pago: false }));
    igual(doTipo(await contasDe(p), "f:f1").estado, "atrasada", "marcada como não paga");
    igual(JSON.stringify((await guardado(p)).meses["2027-03"].contas["f:f1"]), JSON.stringify({ pago: false }), "gravada");
    await p.avaliar(() => window.__cx.limparConta("2027-03", "f:f1"));
    igual(doTipo(await contasDe(p), "f:f1").estado, "considerada", "desfazer volta a considerada");
    // a marca antes do vencimento não vira atrasada
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: false }));
    igual(doTipo(await contasDe(p), "c:k1").estado, "apagar", "ainda não venceu");
  },
  "2.2: fatura paga com valor menor mostra quanto faltou": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas());
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-06", valor: 80 }));
    const ft = doTipo(await contasDe(p), "c:k1");
    igual(ft.estado, "paga", "estado"); igual(ft.valorPago, 80, "valorPago"); igual(ft.valor, 100, "valor"); igual(ft.pagoEm, "2027-03-06", "pagoEm");
  },
  "2.2: fatura zerada não é conta": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas());
    certo(!doTipo(await contasDe(p, "2027-06"), "c:k1"), "junho não tem parcela: sem fatura");
    certo(!!doTipo(await contasDe(p, "2027-05"), "c:k1"), "maio ainda tem");
  },
  "2.2: fixo pulado ou removido some das contas": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas({ meses: { "2027-03": { gastos: [], entradas: [ENTRADA(3000, "2027-03-01")] } } }));
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "f:f1", { pago: "2027-03-05" }));
    const agora = () => p.avaliar(() => window.__cx.naConta("2027-03").agora);
    igual(await agora(), 2000, "3000 − Aluguel pago 1000");
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.fixos[0].pulados = ["2027-03"]; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    certo(!doTipo(await contasDe(p), "f:f1"), "fixo pulado some");
    igual(await agora(), 2000, "pulado: o gasto lançado no mês sai uma vez (como gasto à vista), nem some nem conta em dobro");
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.fixos = []; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    certo(!doTipo(await contasDe(p), "f:f1"), "fixo removido some");
    igual(await agora(), 2000, "removido: o dinheiro do Aluguel não volta para a conta");
    certo(!!(await guardado(p)).meses["2027-03"].contas["f:f1"], "a marca gravada antes não é apagada");
  },
  "2.2: fixo no crédito não é conta": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas({ fixos: [FIXO22({ forma: "Crédito" })] }));
    certo(!doTipo(await contasDe(p), "f:f1"), "fixo no crédito");
  },
  "2.2: contas novas consideradas pagas": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas());
    igual(JSON.stringify((await p.avaliar(() => window.__cx.contasNovasConsideradas())).map((c) => c.vence)), JSON.stringify(["2027-02-05", "2027-03-05"]), "sem aviso anterior: o mês passado e o atual");
    await p.avaliar(() => window.__cx.avisoContasOk());
    igual((await guardado(p)).avisoContas, "2027-03-06", "o Ok grava a data de hoje");
    igual((await p.avaliar(() => window.__cx.contasNovasConsideradas())).length, 0, "depois do Ok não há novas");
  },
  "2.2: conta que vence hoje fica a pagar": async (p) => {
    await fixarHoje(p, "2027-03-05");
    await comPessoas(p, baseContas());
    const al = doTipo(await contasDe(p), "f:f1");
    igual(al.vence, "2027-03-05", "vence hoje"); igual(al.estado, "apagar", "no dia do vencimento ainda está a pagar"); igual(al.pagoEm, null, "sem pagoEm");
  },
  "2.2: fixo no dia 31 vence no último dia de fevereiro": async (p) => {
    await fixarHoje(p, "2027-01-10");
    await comPessoas(p, baseContas({ fixos: [FIXO22({ dia: 31 })] }));
    igual(doTipo(await contasDe(p, "2027-02"), "f:f1").vence, "2027-02-28", "fevereiro de 2027");
    igual(doTipo(await contasDe(p, "2027-04"), "f:f1").vence, "2027-04-30", "abril");
    igual(doTipo(await contasDe(p, "2027-03"), "f:f1").vence, "2027-03-31", "março");
  },
  "2.2: aviso só traz consideradas depois do último Ok": async (p) => {
    // Ok ontem (dia 10): o Aluguel (dia 9) já era considerada e foi visto; a fatura (dia 10) ainda estava a pagar no dia do Ok
    await fixarHoje(p, "2027-03-11");
    await comPessoas(p, baseContas({ fixos: [FIXO22({ dia: 9, desde: "2027-03" })], avisoContas: "2027-03-10" }));
    igual(JSON.stringify((await p.avaliar(() => window.__cx.contasNovasConsideradas())).map((c) => c.id)), JSON.stringify(["c:k1"]), "só a que venceu no dia do Ok");
  },
});

/* 2.2 (tarefa 5): dinheiro na conta (window.__cx.naConta) e "Conferir com o saldo real" */
const naContaDe = (p, k) => p.avaliar((k) => JSON.parse(JSON.stringify(window.__cx.naConta(k))), k);
const ENTRADA = (valor, data) => ({ id: "e" + valor + data, valor, descricao: "Salário", data, criado: 1 });
// março: saldo inicial 1000, salário 2000, Aluguel 1000 (dia 5) e fatura de 500 (dia 10): contas de 1500
const baseSaldo = (extra = {}) => baseContas(Object.assign({ fixos: [FIXO22({ desde: "2027-03" })], compras: [COMPRA22({ valorParcela: 500, parcelas: 1, partes: [{ p: "", v: 500 }] })],
  meses: { "2027-03": { gastos: [], saldoInicial: 1000, entradas: [ENTRADA(2000, "2027-03-01")] } } }, extra));
Object.assign(TESTES, {
  "2.2: na conta desconta a fatura paga e soma o recebido": async (p) => {
    await fixarHoje(p, "2027-03-12");
    await comPessoas(p, baseContas({ fixos: [FIXO22({ valor: 500, dia: 20, desde: "2027-03" })], compras: [COMPRA22({ valorParcela: 1000, parcelas: 1, partes: [{ p: "", v: 700 }, { p: "Ana", v: 300 }] })],
      recebidos: { "2027-03": { Ana: true } }, meses: { "2027-03": { gastos: [], entradas: [ENTRADA(4000, "2027-03-01")], contas: { "c:k1": { pago: "2027-03-10" } } } } }));
    const n = await naContaDe(p, "2027-03");
    igual(n.agora, 3300, "4000 − fatura 1000 + 300 recebidos"); igual(n.depois, 2800, "menos o fixo de 500 a pagar");
    igual(n.origem, "zero", "primeiro mês com entradas"); igual(n.de, "2027-03", "de");
    // sem o recebido, a parte da Ana não volta
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.recebidos = {}; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    igual((await naContaDe(p, "2027-03")).agora, 3000, "sem marcar recebido");
  },
  "2.2: saldo passa de um mês para o outro": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseSaldo());
    const mar = await naContaDe(p, "2027-03");
    igual(mar.agora, 2000, "março agora: 1000 + 2000 − Aluguel (considerado pago dia 5)"); igual(mar.depois, 1500, "depois da fatura a pagar"); igual(mar.origem, "saldo", "origem de março");
    const abr = await naContaDe(p, "2027-04");
    igual(abr.agora, 1500, "abril começa no fim de março (as contas a pagar contam no vencimento)"); igual(abr.origem, "anterior", "origem de abril"); igual(abr.de, "2027-03", "continua de março");
    igual(abr.depois, 500, "abril depois do Aluguel");
    igual((await naContaDe(p, "2027-05")).agora, 500, "maio continua de abril");
    // fatura de março paga só em abril: sai de abril, não de março
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-04-02" }));
    igual((await naContaDe(p, "2027-03")).depois, 2000, "março: a fatura paga em abril não está mais a pagar");
    const abrP = await naContaDe(p, "2027-04");
    igual(abrP.agora, 2000, "abril: começa em 2000; a fatura paga em 02/04 ainda não saiu hoje (06/03)");
    igual(abrP.depois, 500, "abril depois: menos a fatura (02/04) e o Aluguel");
    // atrasada (dia 12, a fatura venceu dia 10) não sai do fim do mês: só no mês em que for paga
    await fixarHoje(p, "2027-03-12");
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: false }));
    const mar2 = await naContaDe(p, "2027-03");
    igual(mar2.agora, 2000, "março com a fatura atrasada"); igual(mar2.depois, 1500, "a atrasada ainda vai sair");
    const abr3 = await naContaDe(p, "2027-04");
    igual(abr3.agora, 2000, "abril: fatura de março atrasada ainda não saiu");
    igual(abr3.depois, 500, "abril depois: menos o Aluguel e a fatura de março atrasada");
    // paga em abril: sai uma vez só, no mês do pagamento
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-04-03" }));
    await fixarHoje(p, "2027-04-05");
    const abr4 = await naContaDe(p, "2027-04");
    igual(abr4.agora, 1500, "05/04: a fatura de março paga em 03/04 saiu"); igual(abr4.depois, 500, "e não sai de novo no depois");
    // saldo informado em abril manda (a fatura paga em 03/04 sai dele)
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.meses["2027-04"].saldoInicial = 700; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    const abr2 = await naContaDe(p, "2027-04");
    igual(abr2.agora, 200, "abril com saldo informado 700 − fatura 500"); igual(abr2.origem, "saldo", "origem"); igual(abr2.de, "2027-04", "de"); igual(abr2.raiz, "saldo", "raiz");
  },
  "2.2: gastos à vista saem da conta, crédito e fixos não em dobro": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseSaldo());
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.meses["2027-03"].gastos = [
      { id: "g1", valor: 100, descricao: "Mercado", caixinha: "a", forma: "Pix", data: "2027-03-02", criado: 1 },
      { id: "g2", valor: 40, descricao: "Jogo", caixinha: "a", forma: "Crédito", data: "2027-03-03", criado: 2 },
      { id: "g3", valor: 60, descricao: "Farmácia", caixinha: "a", forma: "Débito", data: "2027-03-20", criado: 3 }];
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar(); // ao abrir, o Aluguel de março vira gasto (fixoId): sai pela conta, não de novo como gasto
    certo((await guardado(p)).meses["2027-03"].gastos.some((g) => g.fixoId === "f1"), "o fixo foi lançado como gasto");
    const mar = await naContaDe(p, "2027-03");
    igual(mar.agora, 1900, "1000 + 2000 − Aluguel 1000 − Mercado 100 (o crédito e o gasto do dia 20 ainda não)");
    igual((await naContaDe(p, "2027-04")).agora, 1340, "abril parte do fim de março: 3000 − 1500 − 100 − 60");
  },
  "2.2: virada do mês com o app aberto": async (p) => {
    await p.injetar(`(() => { const R = Date; window.__T = new R(2027, 2, 31, 12).getTime();
      class D extends R { constructor(...a) { if (a.length) super(...a); else super(window.__T); } static now() { return window.__T; } } window.Date = D;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.__oculto }); })();`);
    await p.recarregar();
    // Aluguel no dia 31: no dia 31 ainda está a pagar; a fatura (dia 10) foi paga
    const base = baseSaldo({ fixos: [FIXO22({ dia: 31, desde: "2027-03" })] });
    base.meses["2027-04"] = { gastos: [{ id: "g4", valor: 50, descricao: "Mercado", caixinha: "a", forma: "Pix", data: "2027-04-02", criado: 1 }] };
    await comPessoas(p, base);
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-10" }));
    igual((await naContaDe(p, "2027-03")).agora, 2500, "31/03: 1000 + 2000 − fatura 500");
    igual((await naContaDe(p, "2027-04")).agora, 1500, "31/03: abril já conta o Aluguel no vencimento");
    await p.avaliar(() => {
      window.__oculto = true; document.dispatchEvent(new Event("visibilitychange"));
      window.__T = new Date(2027, 3, 1, 9).getTime();
      window.__oculto = false; document.dispatchEvent(new Event("visibilitychange"));
    });
    await p.espera(200);
    igual((await naContaDe(p, "2027-03")).agora, 1500, "01/04: o Aluguel de março virou considerado pago (o cálculo não ficou guardado do dia 31)");
    const abr = await naContaDe(p, "2027-04");
    igual(abr.agora, 1500, "abril parte do fim de março"); igual(abr.origem, "anterior", "origem"); igual(abr.de, "2027-03", "de");
    igual(JSON.stringify((await p.avaliar(() => window.__cx.contasNovasConsideradas())).map((c) => c.id + "@" + c.vence)), JSON.stringify(["f:f1@2027-03-31"]), "o aviso traz o Aluguel de março (a fatura foi marcada como paga)");
    // outro dia sem nada gravado: o cálculo guardado não vale mais
    await p.avaliar(() => { window.__T = new Date(2027, 3, 2, 9).getTime(); });
    igual((await naContaDe(p, "2027-04")).agora, 1450, "02/04: o Mercado do dia 2 já saiu da conta");
  },
  "2.2: sem ponto de partida não mostra na conta": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas({ meses: { "2027-03": { gastos: [{ id: "g1", valor: 100, descricao: "Mercado", caixinha: "a", forma: "Pix", data: "2027-03-02", criado: 1 }] } } }));
    igual(await naContaDe(p, "2027-03"), null, "sem entradas nem saldo inicial");
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.meses["2027-04"] = { gastos: [], entradas: [{ id: "e1", valor: 300, descricao: "Pix", data: "2027-04-02", criado: 1 }] }; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    igual(await naContaDe(p, "2027-03"), null, "a entrada de abril não vale para março");
    igual((await naContaDe(p, "2027-04")).origem, "zero", "abril começa do zero");
  },
  "2.2: Conferir bate depois de pagar a fatura": async (p) => {
    await fixarHoje(p, "2027-03-12");
    await comPessoas(p, baseSaldo());
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-11" }));
    const conferir = async (v) => {
      await p.aba("mes"); await p.clicar('#v-mes [data-act="mes-hoje"]');
      await p.avaliar(() => { document.querySelector("#dSaldo").open = true; });
      await p.digitar("#sAgora", v);
      return p.texto("#sOut");
    };
    const t = (await conferir("1500")).replace(/\s+/g, " ");
    certo(t.includes("Bate certinho"), "1000 + 2000 − Aluguel 1000 − fatura 500 = 1500: " + t);
    certo(/Esperado na conta\s*R\$ 1\.500,00/.test(t), "esperado: " + t);
    // sem saldo inicial nem entradas: a soma dos limites (1000) menos as contas pagas (1500)
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); delete s.meses["2027-03"].saldoInicial; s.meses["2027-03"].entradas = []; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    const t2 = (await conferir("-500")).replace(/\s+/g, " ");
    certo(t2.includes("Bate certinho"), "limites 1000 − contas pagas 1500 = −500: " + t2);
    // conta que começou do zero (entradas em fevereiro, nenhum saldo informado): o Conferir também parte dos limites
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.meses["2027-02"] = { gastos: [], entradas: [{ id: "e2", valor: 2000, descricao: "Salário", data: "2027-02-01", criado: 1 }] }; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    const nz = await naContaDe(p, "2027-03");
    igual(nz.origem, "anterior", "março continua de fevereiro"); igual(nz.raiz, "zero", "a cadeia começou do zero"); igual(nz.agora, 500, "o na conta (Início) existe: 2000 − 1500");
    const t3 = (await conferir("-500")).replace(/\s+/g, " ");
    certo(t3.includes("Bate certinho"), "raiz zero: limites 1000 − contas pagas 1500 = −500: " + t3);
  },
  "2.2: fixo com valor corrigido no mês sai pelo valor do gasto": async (p) => {
    await fixarHoje(p, "2027-03-12");
    await comPessoas(p, baseSaldo({ fixos: [FIXO22({ desc: "Luz", valor: 150, desde: "2027-03" })] }));
    // o gasto que o fixo lançou em março é corrigido para 187 (a conta veio maior); o fixo continua em 150
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.meses["2027-03"].gastos.find((g) => g.fixoId === "f1").valor = 187; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar();
    igual(doTipo(await contasDe(p), "f:f1").valor, 187, "a conta de março mostra o valor do gasto");
    igual(doTipo(await contasDe(p, "2027-04"), "f:f1").valor, 150, "abril (sem gasto lançado ainda) usa o valor do fixo");
    const mar = await naContaDe(p, "2027-03");
    igual(mar.agora, 1000 + 2000 - 187 - 500, "sai 187, não 150 (e o gasto não sai de novo)");
    igual((await naContaDe(p, "2027-04")).agora, 2313, "abril começa no fim de março certo");
  },
  "2.2: conta paga com data futura sai do depois, não do agora": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseSaldo());
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-08" }));
    const mar = await naContaDe(p, "2027-03");
    igual(mar.agora, 2000, "06/03: a fatura agendada para 08/03 ainda não saiu"); igual(mar.depois, 1500, "mas sai no depois");
    await fixarHoje(p, "2027-03-08");
    const mar2 = await naContaDe(p, "2027-03");
    igual(mar2.agora, 1500, "08/03: saiu"); igual(mar2.depois, 1500, "uma vez só");
  },
});
/* 2.2 (tarefa 6): Início novo (contas do mês, na conta, setas de mês, ritmo do dia a dia) e a folha de pagamento */
const F6 = (extra = {}) => FIXO22(Object.assign({ dia: 8, desde: "2027-03" }, extra));
const CONTAS6 = (extra = {}) => baseContas(Object.assign({ fixos: [F6()], compras: [COMPRA22({ caixinha: "a", partes: undefined })] }, extra));
const linhaConta = (p, id) => p.avaliar((id) => { const e = document.querySelector('#mesContas [data-id="' + id + '"]'); return e ? e.textContent.replace(/\s+/g, " ").trim() : null; }, id);
Object.assign(TESTES, {
  "2.2: Início com contas do mês num cartão só": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, CONTAS6());
    await p.aba("inicio");
    igual(await p.avaliar(() => !!document.querySelector("#inVencer") || !!document.querySelector("#inFatura")), false, "o A vencer e a Fatura saíram do Início");
    await p.aba("mes");
    certo(await p.visivel("#mesContas"), "a lista das contas está visível no Mês");
    const t = await p.texto("#mesContas");
    certo(t.includes("Contas do mês") && t.includes("Fatura Nubank") && t.includes("Aluguel"), "a fatura e os fixos na mesma lista: " + t);
    certo(t.includes("0 de 2 pagas"), "contagem: " + t);
    certo((await linhaConta(p, "f:f1")).includes("vence em 2 dias"), "vence em 2 dias: " + await linhaConta(p, "f:f1"));
    certo((await linhaConta(p, "c:k1")).includes("vence em 4 dias") && (await linhaConta(p, "c:k1")).includes("R$ 100,00"), "a fatura: " + await linhaConta(p, "c:k1"));
    certo(t.includes("falta pagar R$ 1.100,00"), "o que falta pagar: " + t);
    await p.aba("mes");
    await p.clicar('#mesContas [data-id="f:f1"]');
    certo((await linhaConta(p, "f:f1")).includes("paga em 06/03"), "tocar em a pagar marca paga hoje: " + await linhaConta(p, "f:f1"));
    igual(await p.avaliar(() => !!document.querySelector("#folhaPag") && !document.querySelector("#folhaPag").hidden), false, "marcar não abre a folha");
    igual((await guardado(p)).meses["2027-03"].contas["f:f1"].pago, "2027-03-06", "gravado com a data de hoje");
    const t2 = await p.texto("#mesContas");
    certo(t2.includes("1 de 2 pagas") && t2.includes("falta pagar R$ 100,00"), "depois de pagar: " + t2);
  },
  "2.2: ritmo ignora os fixos": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, { fixos: [FIXO22({ valor: 2000, dia: 5, desde: "2027-03" })], limitesPadrao: { a: 3500 }, cartoes: [] });
    await p.aba("inicio");
    certo((await guardado(p)).meses["2027-03"].gastos.some((g) => g.fixoId === "f1"), "o fixo foi lançado como gasto");
    await p.aba("graficos"); // 2.3: o selo do ritmo fica nos Gráficos
    const chip = await p.texto("#gRitmoChip");
    certo(/ritmo/.test(chip) && !/acima/.test(chip), "só com o fixo o ritmo não passa: " + chip);
    // o ideal desconta o fixo: (3500 − 2000) × 10 ÷ 31 = 483,87; um gasto à mão de 600 passa do ritmo
    await lancar(p, 600, "Mercado"); await p.aba("graficos");
    certo(/acima do ritmo/.test(await p.texto("#gRitmoChip")), "o gasto à mão passa do ideal do dia a dia: " + await p.texto("#gRitmoChip"));
    igual(await p.texto("#gRitmoChip"), "R$ 116 acima do ritmo", "600 − 483,87 (o fixo não conta nem como gasto nem no ideal)");
  },
  "2.2: caixinha só de fixos não fica laranja": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, { caixinhas: [{ id: "casa", nome: "Casa e contas", cor: "#9C9BF5" }, { id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "mix", nome: "Mistura", cor: "#8FD3B4" }], limitesPadrao: { casa: 1200, lazer: 500, mix: 300 }, cartoes: [],
      fixos: [FIXO22({ caixinha: "casa", valor: 1000, dia: 5, desde: "2027-03" }), FIXO22({ id: "f2", desc: "Luz", caixinha: "casa", valor: 200, dia: 20, desde: "2027-03" }), FIXO22({ id: "f3", desc: "Assinatura", caixinha: "mix", valor: 100, dia: 5, desde: "2027-03" })],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 50, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 }, { id: "g2", valor: 20, descricao: "Café", caixinha: "mix", forma: "Pix", data: "2027-03-02", criado: 2 }] } } });
    await p.aba("inicio");
    const b = '#inCx .n-bloco[data-cx="casa"]';
    certo((await p.texto(b)).includes("reservado para contas · 1 de 2 pagas"), "a caixinha só de fixos: " + await p.texto(b));
    igual(await p.avaliar((q) => document.querySelector(q).classList.contains("n-reserva"), b), true, "marcada como reservada");
    igual(await p.avaliar((q) => getComputedStyle(document.querySelector(q + " .v")).display, b), "none", "o R$ 0,00 laranja não aparece");
    igual(await p.texto(b + " small"), "", "sem aviso de estouro");
    // com um gasto à mão (ou sem fixo nenhum), a caixinha mostra a sobra de sempre
    for (const id of ["lazer", "mix"]) certo(!(await p.texto('#inCx .n-bloco[data-cx="' + id + '"]')).includes("reservado"), id + " não é só de fixos");
    certo((await p.texto('#inCx .n-bloco[data-cx="lazer"]')).includes("R$ 450,00"), "Lazer mostra a sobra: " + await p.texto('#inCx .n-bloco[data-cx="lazer"]'));
  },
  "2.2: barrinha da caixinha mostra o uso": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, { caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "dia", nome: "Dia a dia", cor: "#8FD3B4" }, { id: "sem", nome: "Sem limite", cor: "#9C9BF5" }], limitesPadrao: { lazer: 500, dia: 100, sem: 0 }, cartoes: [],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 125, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 }, { id: "g2", valor: 130, descricao: "Mercado", caixinha: "dia", forma: "Pix", data: "2027-03-02", criado: 2 }, { id: "g3", valor: 10, descricao: "Teste", caixinha: "sem", forma: "Pix", data: "2027-03-02", criado: 3 }] } } });
    await p.aba("inicio");
    const larg = (id) => p.avaliar((id) => { const i = document.querySelector('#inCx .n-bloco[data-cx="' + id + '"] .n-fita i'); return i ? i.style.width + "|" + i.style.background : null; }, id);
    certo((await larg("lazer")).startsWith("25%"), "25% do limite: " + await larg("lazer"));
    certo((await larg("dia")).startsWith("100%") && (await larg("dia")).includes("var(--over)"), "estourou: cheia e em alerta: " + await larg("dia"));
    certo((await larg("sem")).startsWith("100%"), "sem limite e com gasto: cheia: " + await larg("sem"));
    igual(await animando(p), 0, "com reduzir movimento nada anima");
  },
  "2.2: barrinhas e aviso animam e terminam no valor real": { movimento: true, fn: async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas({ fixos: [FIXO22()], compras: [], caixinhas: [{ id: "a", nome: "Contas", cor: "#9C9BF5" }], limitesPadrao: { a: 4000 } }));
    // conta as entradas do aviso (o app desenha as contas também com o Mês escondido)
    await p.avaliar(() => { window.__avisoEntrou = 0; const o = Element.prototype.animate; Element.prototype.animate = function (...a) { if (this.classList && this.classList.contains("n-avisoc")) window.__avisoEntrou++; return o.apply(this, a); }; });
    await p.aba("inicio");
    igual(await p.avaliar(() => window.__avisoEntrou), 0, "com o Mês escondido o aviso não gasta a entrada");
    await p.aba("mes");
    igual(await p.avaliar(() => window.__avisoEntrou), 1, "o aviso entra quando o Mês aparece");
    await p.aba("inicio");
    await p.espera(3800);
    igual(await p.avaliar(() => document.querySelector('#inCx .n-bloco[data-cx="a"] .n-fita i').style.width), "25%", "a barrinha chega ao uso real (1000 de 4000)");
    await p.aba("mes"); await p.espera(600);
    igual(await p.avaliar(() => window.__avisoEntrou), 1, "o aviso entra uma vez só");
    igual(await p.avaliar(() => getComputedStyle(document.querySelector("#mesContas .n-avisoc")).opacity), "1", "o aviso termina visível");
    igual(await animando(p), 0, "nenhuma animação sobra");
  } },
  "2.2: caixinha estourada por fixos continua avisando": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, { caixinhas: [{ id: "casa", nome: "Casa e contas", cor: "#9C9BF5" }], limitesPadrao: { casa: 800 }, cartoes: [], fixos: [FIXO22({ caixinha: "casa", valor: 1000, dia: 5, desde: "2027-03" })] });
    await p.aba("inicio");
    const t = await p.texto('#inCx .n-bloco[data-cx="casa"]');
    certo(t.includes("passou R$ 200,00") && !t.includes("reservado"), "fixos acima do limite não escondem o estouro: " + t);
  },
  "2.2: setas de mês no Início": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CONTAS6());
    await p.aba("inicio");
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "março", "começa no mês de hoje");
    await p.clicar('#inResumo [data-act="ini-prev"]');
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "fevereiro", "seta para trás");
    await p.aba("mes"); igual(await p.texto("#mesLabel"), "Fevereiro de 2027", "o Mês abre em fevereiro");
    await p.aba("graficos"); igual(await p.texto("#mesLabel"), "Fevereiro de 2027", "os Gráficos abrem em fevereiro");
    await p.aba("inicio");
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "fevereiro", "voltar ao Início mantém o mês");
    certo(await p.visivel('#inResumo [data-act="ini-hoje"]'), "com outro mês, o botão de hoje aparece");
    // 2.3: o selo dos dias fica no resumo do Mês, que segue o mês do Início
    await p.aba("mes"); certo((await p.texto("#mesResumo .n-chips")).includes("encerrado"), "mês passado: " + await p.texto("#mesResumo .n-chips"));
    await p.aba("inicio");
    await p.clicar('#inResumo [data-act="ini-hoje"]');
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "março", "o botão do meio volta a hoje");
    igual(await p.visivel('#inResumo [data-act="ini-hoje"]'), false, "no mês de hoje o botão some");
    await p.clicar('#inResumo [data-act="ini-next"]');
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "abril", "seta para frente");
    await p.aba("mes"); igual(await p.texto("#mesLabel"), "Abril de 2027", "o Mês acompanha");
    certo((await p.texto("#mesResumo .n-chips")).includes("ainda não começou"), "mês futuro: " + await p.texto("#mesResumo .n-chips"));
    // as contas do mês (agora no Mês) são as do mês escolhido no Início (abril: só o Aluguel e a fatura da 2ª parcela)
    await p.aba("inicio");
    await p.aba("mes");
    certo(await p.visivel("#mesContas"), "a lista das contas está visível no Mês");
    const t = await p.texto("#mesContas");
    certo(t.includes("Aluguel") && t.includes("Fatura Nubank") && t.includes("vence dia 8"), "contas de abril: " + t);
  },
  "2.2: aviso de consideradas aparece uma vez": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseContas({ fixos: [FIXO22()], compras: [] })); // Aluguel dia 5 desde janeiro: fevereiro e março já viraram considerada
    await p.aba("mes");
    const av = () => p.texto("#mesContas .n-avisoc");
    certo((await av() || "").includes("2 contas venceram e foram consideradas pagas"), "o aviso: " + await av());
    await p.clicar('#mesContas [data-act="ini-ok"]');
    igual(await p.avaliar(() => !!document.querySelector("#mesContas .n-avisoc")), false, "o Ok tira o aviso");
    igual((await guardado(p)).avisoContas, "2027-03-06", "e grava o dia");
    await p.recarregar(); await p.aba("mes");
    igual(await p.avaliar(() => !!document.querySelector("#mesContas .n-avisoc")), false, "recarregar não traz de volta");
    // uma conta nova que vence depois do Ok traz o aviso de novo, só com ela
    await fixarHoje(p, "2027-04-06");
    await p.aba("mes");
    certo((await av() || "").includes("1 conta venceu e foi considerada paga"), "aviso da conta nova: " + await av());
  },
  "2.2: Conferir leva à primeira conta do aviso": async (p) => {
    await fixarHoje(p, "2027-04-06");
    await comPessoas(p, baseContas({ fixos: [FIXO22({ desde: "2027-03", dia: 31 })], compras: [], avisoContas: "2027-03-30" })); // Aluguel de março (dia 31) é a conta do aviso
    await p.aba("inicio");
    certo((await p.texto("#inResumo .n-mes")).toLowerCase() === "abril", "o Início abre em abril");
    await p.aba("mes");
    await p.clicar('#mesContas [data-act="ini-conferir"]');
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "março", "Conferir vai ao mês da conta");
    igual(await p.texto("#mesLabel"), "Março de 2027", "o Mês mostra o mês da conta");
    igual(await p.abaAtual(), "mes", "continua no Mês");
    const marcada = await p.avaliar(() => { const e = document.querySelector('#mesContas [data-id="f:f1"]'); return !!e && e.classList.contains("n-destaque"); });
    igual(marcada, true, "a conta fica em destaque");
    certo((await linhaConta(p, "f:f1")).includes("considerada paga em 31/03"), "a conta: " + await linhaConta(p, "f:f1"));
  },
  "2.3: Início mostra as próximas contas": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, CONTAS6({ fixos: [F6(), FIXO22({ id: "f2", desc: "Seguro", dia: 20, desde: "2027-03", valor: 70 })] }));
    await p.aba("inicio");
    certo(await p.visivel("#inProx"), "a linha das próximas contas aparece");
    const t = await p.texto("#inProx");
    certo(t.includes("Aluguel · dia 8 · R$ 1.000,00") && t.includes("Fatura Nubank · dia 10 · R$ 100,00"), "o fixo e a fatura: " + t);
    certo(t.indexOf("Aluguel") < t.indexOf("Fatura Nubank"), "pela data: " + t);
    certo(!t.includes("Seguro"), "só as duas primeiras: " + t);
    certo(!t.includes("para conferir"), "nada para conferir: " + t);
    igual(await p.avaliar(() => { const b = document.getElementById("inProx"); return b.tagName + "|" + b.dataset.go; }), "BUTTON|mes", "é um botão que leva ao Mês");
    await p.print("2-3-inicio-proximas");
    await p.clicar("#inProx"); await p.espera(300);
    igual(await p.avaliar(() => location.hash), "#mes", "tocar abre o Mês");
    certo(await p.visivel("#mesContas"), "as contas do mês aparecem no Mês");
    const vista = await p.avaliar(() => { const r = document.getElementById("mesContas").getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; });
    igual(vista, true, "a tela rola até as contas do mês");
    // pagar no Mês atualiza a linha do Início
    await p.clicar('#mesContas [data-id="f:f1"]');
    await p.aba("inicio");
    const t2 = await p.texto("#inProx");
    certo(!t2.includes("Aluguel") && t2.includes("Fatura Nubank") && t2.includes("Seguro · dia 20 · R$ 70,00"), "depois de pagar o Aluguel: " + t2);
    // contas consideradas pagas novas: "N para conferir"
    await comPessoas(p, baseContas({ fixos: [FIXO22()], compras: [] })); // Aluguel dia 5 desde janeiro: fevereiro e março consideradas
    await p.aba("inicio");
    certo(await p.visivel("#inProx"), "só com contas para conferir a linha aparece");
    certo((await p.texto("#inProx")).includes("2 para conferir"), "para conferir: " + await p.texto("#inProx"));
  },
  "2.3: Início sem contas não mostra a linha": async (p) => {
    await p.avaliar(() => { localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 100 } })); });
    await p.recarregar();
    igual(await p.visivel("#inProx"), false, "sem contas, nada de linha");
    igual(await p.avaliar(() => document.getElementById("inProx").hidden), true, "a linha fica escondida");
    // todas pagas e nada para conferir: também some
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, CONTAS6());
    await p.avaliar(() => { window.__cx.marcarConta("2027-03", "f:f1", { pago: "2027-03-06" }); window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-06" }); });
    await p.recarregar(); await p.aba("inicio");
    igual(await p.visivel("#inProx"), false, "tudo pago: nada de linha");
  },
  "2.3: Início enxuto": async (p) => {
    await comExemplo(p);
    const t = await p.texto("#inResumo");
    certo(t.includes("Saldo do mês"), "o rótulo do saldo: " + t);
    const pos = await p.avaliar(() => { const r = [...document.querySelectorAll("#inResumo .n-rot")].find((e) => e.textContent.trim() === "Saldo do mês"), v = document.querySelector("#inSobra"); return r && v ? r.getBoundingClientRect().bottom <= v.getBoundingClientRect().top + 1 : null; });
    igual(pos, true, "o rótulo fica acima do valor");
    const dia = await p.avaliar(() => document.querySelector("#inResumo .dia").innerText.replace(/\s+/g, " ").trim());
    certo(/^de R\$ 1\.500,00 · R\$ [\d.]+,\d\d por dia$/.test(dia), "linha do total e do por dia: " + dia);
    // o ? do saldo não fala mais de uma etiqueta de ritmo no Início: o ritmo está nos Gráficos
    await p.clicar('#inResumo [data-act="qm"]');
    const ajuda = await p.texto("#v-inicio .qmtxt");
    certo(!ajuda.includes("etiqueta do ritmo") && ajuda.includes("Em Mês › Gráficos, o ritmo") /* 2.4: os Gráficos moram no Mês */ && ajuda.includes("Saldo do mês"), "ajuda do saldo: " + ajuda);
    await p.clicar('#inResumo [data-act="qm"]');
    // o que saiu do Início (continua em Gráficos, Metas e Mês)
    const fora = await p.avaliar(() => ["#chipRitmo", "#chipDias", "#inRitmo", "#inMetas", "#inUltimos", ".n-fatos", "#inPlano", ".atalhos"].filter((q) => document.querySelector("#v-inicio " + q)));
    igual(fora.join(","), "", "peças que deviam ter saído do Início");
    // a linha de links no fim, perto da de Apoie · Temas, com os destinos de antes dos atalhos
    const links = await p.avaliar(() => [...document.querySelectorAll("#inLinks [data-go]")].map((b) => b.textContent.trim() + ">" + b.dataset.go + (b.dataset.open ? "/" + b.dataset.open : "")));
    igual(links.join(" | "), "Registrar entrada>mes/dEnt | Gastos fixos>mes/dFixos | Calculadoras>calc | Como usar>guia | Gráficos>graficos", "links do Início");
    const perto = await p.avaliar(() => { const l = document.querySelector("#inLinks"), a = document.querySelector('#v-inicio a[href="#ajustes"]').closest("p"); return l.nextElementSibling === a && l.getBoundingClientRect().bottom <= a.getBoundingClientRect().top + 1; });
    igual(perto, true, "a linha de links fica logo acima da de Apoie · Temas");
    await p.clicar('#inLinks [data-open="dEnt"]'); await p.espera(250);
    igual(await p.abaAtual(), "mes", "Registrar entrada abre o Mês");
    igual(await p.avaliar(() => document.querySelector("#dEnt").open && document.activeElement && document.activeElement.id), "eValor", "com as entradas abertas e o foco no valor");
    await p.aba("inicio"); await p.clicar('#inLinks [data-open="dFixos"]'); await p.espera(250);
    igual(await p.avaliar(() => document.querySelector("#dFixos").open && document.activeElement && document.activeElement.id), "xValor", "Gastos fixos abre os fixos com o foco no valor");
    await p.aba("inicio"); await p.clicar('#inLinks [data-go="guia"]');
    igual(await p.abaAtual(), "guia", "Como usar");
    // metas continuam na aba Metas
    await p.aba("metas");
    certo(await p.visivel("#v-metas"), "a aba Metas abre");
    // mês sem limites: o total diz que não há limite, em vez de "de R$ 0,00"
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 0 } })));
    await p.recarregar(); await p.aba("inicio");
    const d0 = await p.avaliar(() => document.querySelector("#inResumo .dia").innerText.replace(/\s+/g, " ").trim());
    certo(d0.startsWith("sem limite") && !d0.includes("de R$ 0,00"), "sem limites: " + d0);
    // aviso de backup compacto no Início (uma linha e o botão); a explicação inteira continua no Mês
    await p.avaliar(() => { const d = new Date(), k = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 500 }, meses: { [k]: { gastos: [{ id: "g1", valor: 10, descricao: "Pão", caixinha: "a", forma: "Pix", data: k + "-01" }] } } })); });
    await p.tamanho(320, 640); await p.recarregar(); await p.aba("inicio");
    const av = await p.avaliar(() => { const b = document.querySelector("#inBanner .banner"), s = b && b.querySelector("span"), bt = b && b.querySelector('[data-act="exp"]');
      if (!b) return null; const rs = s.getBoundingClientRect(), rb = bt && bt.getBoundingClientRect();
      return { txt: s.textContent, alto: Math.round(b.getBoundingClientRect().height), botao: !!rb && rs.width > 0 && rb.left >= rs.right - 1 && rb.top < rs.bottom && rb.bottom > rs.top }; });
    certo(av && av.txt === "Sem backup: se o aparelho se perder, os dados vão junto." && av.botao, "aviso curto com o botão ao lado: " + JSON.stringify(av));
    // 2.4 (decisão 6 do desenho): no Mês o aviso também é uma linha com o botão, no Resumo
    await p.aba("mes");
    certo(await p.visivel("#exBanner .banner"), "o aviso de backup à vista no Resumo do Mês");
    const am = await p.avaliar(() => { const b = document.querySelector("#exBanner .banner"), s = b && b.querySelector("span"), bt = b && b.querySelector('[data-act="exp"]');
      if (!b) return null; const rs = s.getBoundingClientRect(), rb = bt && bt.getBoundingClientRect();
      return { txt: s.textContent, botao: !!rb && rs.width > 0 && rb.left >= rs.right - 1 && rb.top < rs.bottom && rb.bottom > rs.top }; });
    certo(am && am.txt === "Sem backup: se o aparelho se perder, os dados vão junto." && am.botao, "no Mês, aviso curto com o botão ao lado: " + JSON.stringify(am));
    // 2.4: backup antigo: o aviso diz o risco e cabe em até 3 linhas ao lado do botão em 320 px
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-backup", JSON.stringify(Date.now() - 30 * 86400000)));
    await p.recarregar(); await p.aba("inicio");
    const ab = await p.avaliar(() => { const s = document.querySelector("#inBanner .banner span"); if (!s) return null; const lh = parseFloat(getComputedStyle(s).lineHeight) || 20;
      return { txt: s.textContent, linhas: Math.round(s.getBoundingClientRect().height / lh), sobra: document.documentElement.scrollWidth - innerWidth }; });
    certo(ab && /^Último backup há 30 dias/.test(ab.txt) && ab.linhas <= 3 && ab.sobra <= 0, "aviso de backup antigo em 320 px: " + JSON.stringify(ab));
    await p.print("24-backup-antigo-320");
  },
  "2.3: Início não se refaz pelo que saiu dele": async (p) => {
    await comExemplo(p);
    await p.avaliar(() => { document.querySelector("#inSobra").__marca = 1; });
    // uma entrada só aparecia no "entrou" do Início, que saiu: o arco não é refeito
    await p.clicar('#inLinks [data-open="dEnt"]'); await p.espera(250);
    await p.digitar("#eValor", "500"); await p.digitar("#eDesc", "Extra"); await enviar(p, "#fEnt");
    certo((await p.texto("#mesResumo .n-fatos")).includes("entrou"), "a entrada aparece no resumo do Mês: " + await p.texto("#mesResumo .n-fatos"));
    await p.aba("inicio");
    igual(await p.avaliar(() => document.querySelector("#inSobra").__marca), 1, "a entrada não refaz o Início");
    // o saldo e as próximas contas continuam acompanhando
    const antes = await p.texto("#inSobra");
    await lancar(p, 10, "Café"); await p.espera(700);
    certo((await p.texto("#inSobra")) !== antes, "o saldo muda depois de lançar: " + antes + " → " + await p.texto("#inSobra"));
  },
  "2.3: saldo com valor grande cabe": async (p) => {
    await p.avaliar(() => localStorage.setItem("caixinhas-orologia-v1", JSON.stringify({ onboarded: true, guiaVisto: true, caixinhas: [{ id: "a", nome: "Tudo", cor: "#9C9BF5" }], limitesPadrao: { a: 100000 } })));
    await p.tamanho(320, 640); await p.recarregar();
    igual(await p.texto("#inSobra"), "R$ 100.000,00", "o saldo");
    const m = await p.avaliar(() => {
      const r = document.querySelector("#inResumo"), caixa = document.querySelector(".n-arco-caixa").getBoundingClientRect();
      // nada com rolagem de lado e nenhum texto saindo do cartão do resumo
      const rr = r.getBoundingClientRect(), nome = (e) => e.id || (typeof e.className === "string" ? e.className : e.tagName);
      const estoura = [r, ...r.querySelectorAll("*")].filter((e) => getComputedStyle(e).overflowX !== "visible" && e.scrollWidth > e.clientWidth + 1).map(nome)
        .concat([...r.querySelectorAll("span, p, b, button")].filter((e) => e.textContent.trim() && e.getClientRects().length && (e.getBoundingClientRect().left < rr.left - 0.5 || e.getBoundingClientRect().right > rr.right + 0.5)).map(nome));
      const fora = [...r.querySelectorAll(".n-arco-c > *")].filter((e) => { const b = e.getBoundingClientRect(); return b.left < caixa.left - 0.5 || b.right > caixa.right + 0.5; }).map((e) => e.className || e.id);
      // o rótulo e a linha do total ficam no miolo do arco (sem encostar nas pontas da trilha)
      const miolo = r.querySelector(".n-arco-c").getBoundingClientRect();
      fora.push(...[...r.querySelectorAll(".n-arco-c .n-rot, .n-arco-c .dia > span")].filter((e) => { if (!e.getClientRects().length) return false; const b = e.getBoundingClientRect(); return b.left < miolo.left - 0.5 || b.right > miolo.right + 0.5; }).map((e) => e.className || e.dataset.d));
      return { pagina: document.documentElement.scrollWidth - innerWidth, estoura: estoura.join(","), fora: fora.join(","), dia: r.querySelector(".dia").innerText.replace(/\s+/g, " ").trim() };
    });
    certo(m.pagina <= 0, "o Início passa " + m.pagina + "px da largura");
    igual(m.estoura, "", "peças do resumo com rolagem de lado");
    igual(m.fora, "", "textos do centro que passam da caixa do arco");
    certo(m.dia.startsWith("de R$ 100.000,00"), "o total: " + m.dia);
    // a quebra de linha cai entre "de R$ X ·" e "R$ Y por dia": a segunda linha não começa pelo separador
    const q = await p.avaliar(() => { const a = document.querySelector('#inResumo .dia [data-d="rot"]'), b = document.querySelector('#inResumo .dia [data-d="pordia"]'); return { a: a.textContent, b: b.textContent.trim(), quebrou: b.getBoundingClientRect().top > a.getBoundingClientRect().top + 2 }; });
    certo(q.quebrou && / ·$/.test(q.a) && !q.b.startsWith("·"), "o separador fica na primeira parte: " + JSON.stringify(q));
    await p.print("23-inicio-simples-grande-320");
  },
  "2.3: prints do Início simples (escuro e claro)": async (p) => {
    await comExemplo(p);
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); await p.aba("inicio"); }
      for (const [w, h] of [[320, 700], [412, 900], [1280, 800]]) {
        await p.tamanho(w, h); await p.espera(250);
        const s = await p.avaliar(() => document.documentElement.scrollWidth - innerWidth);
        certo(s <= 0, `o Início passa ${s}px da largura em ${w}px (${tema})`);
        await p.print(`23-inicio-simples-${tema}-${w}`, true);
      }
    }
  },
  "2.2: Últimos 6 meses não fica no Início do PC": async (p) => {
    await comExemplo(p);
    await p.tamanho(1280, 800); await p.recarregar();
    igual(await p.avaliar(() => !!document.getElementById("seisIni")), false, "o cartão saiu");
    igual((await p.texto("#v-inicio")).includes("Últimos 6 meses"), false, "nem o título");
    await p.aba("graficos");
    certo((await p.texto("#mesPGraf")).includes("Últimos 6 meses"), "os Gráficos continuam com ele");
  },
  "2.2: folha de pagamento: data, desfazer e ainda não paguei": { nativo: true, fn: async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, CONTAS6({ fixos: [F6(), FIXO22({ id: "f2", desc: "Seguro", dia: 3, desde: "2027-03", valor: 70 })] }));
    await p.aba("mes");
    const aberta = () => p.avaliar(() => { const e = document.querySelector("#folhaPag"); return !!e && !e.hidden; });
    // considerada paga: abre "Confirmar que paguei" e "Ainda não paguei"
    await p.clicar('#mesContas [data-id="f:f2"]');
    igual(await aberta(), true, "tocar numa considerada abre a folha");
    igual(await p.avaliar(() => document.querySelector("#pData").value), "2027-03-03", "a data vem do vencimento");
    certo((await p.texto("#folhaPag")).includes("Seguro"), "diz qual conta");
    igual(await p.avaliar(() => document.querySelector("#pValorL").hidden), true, "fixo não pede valor pago");
    igual(await p.avaliar(() => document.querySelector('[data-act="pag-desfazer"]').hidden), true, "considerada não tem o que desfazer");
    await p.clicar('#folhaPag [data-act="pag-naopaguei"]');
    igual(await aberta(), false, "a folha fecha");
    certo((await linhaConta(p, "f:f2")).includes("atrasada desde 03/03"), "atrasada: " + await linhaConta(p, "f:f2"));
    igual(JSON.stringify((await guardado(p)).meses["2027-03"].contas["f:f2"]), JSON.stringify({ pago: false }), "gravada como não paga");
    // atrasada: pode marcar paga com outra data
    await p.clicar('#mesContas [data-id="f:f2"]');
    await p.digitar("#pData", "2027-03-05");
    await enviar(p, "#fPag");
    certo((await linhaConta(p, "f:f2")).includes("paga em 05/03"), "paga na data escolhida: " + await linhaConta(p, "f:f2"));
    // paga: desfazer volta ao automático (considerada, pois já venceu)
    await p.clicar('#mesContas [data-id="f:f2"]');
    await p.clicar('#folhaPag [data-act="pag-desfazer"]');
    certo((await linhaConta(p, "f:f2")).includes("considerada paga em 03/03"), "desfeita: " + await linhaConta(p, "f:f2"));
    igual("f:f2" in ((await guardado(p)).meses["2027-03"].contas || {}), false, "a marca saiu do que está guardado");
    // data vazia não salva
    await p.clicar('#mesContas [data-id="f:f2"]'); await p.digitar("#pData", ""); await enviar(p, "#fPag");
    igual(await aberta(), true, "sem data a folha continua aberta");
    // Esc fecha; o voltar do Android também
    await tecla(p, "Escape"); await p.espera(300);
    igual(await aberta(), false, "o Esc fecha a folha");
    await p.clicar('#mesContas [data-id="f:f2"]');
    await p.avaliar(() => { window.__nativo.voltar(); }); await p.espera(350);
    igual(await aberta(), false, "o voltar do Android fecha a folha");
    igual(await p.abaAtual(), "mes", "e continua no Mês");
    await p.clicar('#mesContas [data-id="f:f2"]');
    await p.clicar("#folhaPag .folha-fundo");
    igual(await aberta(), false, "tocar no fundo fecha");
  } },
  "2.2: folha de pagamento: fatura paga com valor menor mostra quanto faltou": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, CONTAS6());
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-06", valor: 80 }));
    await p.recarregar(); await p.aba("mes");
    certo((await linhaConta(p, "c:k1")).includes("faltou R$ 20,00"), "na lista: " + await linhaConta(p, "c:k1"));
    await p.clicar('#mesContas [data-act="qm"]');
    certo((await p.texto("#mesContas .qmtxt")).includes("Se já pagou junto, ou quando pagar, corrija o valor pago"), "a ajuda das contas: " + await p.texto("#mesContas .qmtxt"));
    await p.clicar('#mesContas [data-act="qm"]');
    await p.clicar('#mesContas [data-id="c:k1"]');
    certo((await p.texto("#folhaPag")).includes("faltou R$ 20,00 da fatura"), "na folha: " + await p.texto("#folhaPag"));
    certo((await p.texto("#folhaPag")).includes("Se já pagou junto, ou quando pagar, corrija aqui o valor pago."), "a orientação do faltou: " + await p.texto("#folhaPag"));
    igual(await p.avaliar(() => document.querySelector("#pValor").value), "80", "o valor pago vem preenchido");
    await p.digitar("#pValor", "100");
    certo(!(await p.texto("#folhaPag")).includes("faltou"), "pagando tudo não falta nada: " + await p.texto("#folhaPag"));
    await p.digitar("#pValor", "70");
    certo((await p.texto("#folhaPag")).includes("faltou R$ 30,00 da fatura"), "70 pagos: " + await p.texto("#folhaPag"));
    await enviar(p, "#fPag");
    igual((await guardado(p)).meses["2027-03"].contas["c:k1"].valor, 70, "o valor pago fica gravado");
    // total: a marca guarda o valor pago (se a fatura mudar depois, o que saiu da conta não muda)
    await p.clicar('#mesContas [data-id="c:k1"]'); await p.digitar("#pValor", "100"); await enviar(p, "#fPag");
    igual(JSON.stringify((await guardado(p)).meses["2027-03"].contas["c:k1"]), JSON.stringify({ pago: "2027-03-06", valor: 100 }), "o valor igual ao total também é guardado");
    // valor inválido
    await p.clicar('#mesContas [data-id="c:k1"]'); await p.digitar("#pValor", "0"); await enviar(p, "#fPag");
    igual(await p.avaliar(() => !document.querySelector("#folhaPag").hidden), true, "valor zero não salva");
  },
  "2.3: na conta fica no Mês": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseSaldo());
    await p.aba("inicio");
    igual(await p.avaliar(() => !!document.getElementById("inNaConta")), false, "o na conta saiu do Início");
    await p.aba("mes");
    const t = await p.texto("#mesNaConta");
    certo(t.includes("na conta ≈ R$ 2.000,00") && t.includes("depois das contas ≈ R$ 1.500,00"), "na conta: " + t);
    const ordem = await p.avaliar(() => { const a = document.querySelector("#mesResumo .big").getBoundingClientRect().top, b = document.querySelector("#mesNaConta").getBoundingClientRect().top, c = document.querySelector("#mesResumo .n-chips").getBoundingClientRect().top; return a < b && b < c; });
    igual(ordem, true, "fica entre a sobra e as etiquetas");
    await p.clicar('#mesNaConta [data-act="qm"]');
    certo((await p.texto("#v-mes .qmtxt")).includes("saldo que você informou em março de 2027"), "o ? diz de onde veio: " + await p.texto("#v-mes .qmtxt"));
    await p.clicar('#v-mes [data-act="mes-next"]');
    certo((await p.texto("#mesNaConta")).includes("na conta ≈ R$ 1.500,00"), "abril: " + await p.texto("#mesNaConta"));
    await p.clicar('#mesNaConta [data-act="qm"]');
    certo((await p.texto("#v-mes .qmtxt")).includes("Continua de março de 2027"), "abril continua de março: " + await p.texto("#v-mes .qmtxt"));
    // sem ponto de partida o app fica calado
    await comPessoas(p, CONTAS6()); await p.aba("mes");
    igual(await p.visivel("#mesNaConta"), false, "sem entradas nem saldo, nada de na conta");
    // só com entradas, sem saldo informado: a ajuda aponta o Conferir com o saldo real, no mesmo Mês
    await comPessoas(p, CONTAS6({ meses: { "2027-03": { gastos: [], entradas: [ENTRADA(2000, "2027-03-01")] } } })); await p.aba("mes");
    await p.clicar('#mesNaConta [data-act="qm"]');
    certo((await p.texto("#v-mes .qmtxt")).includes("em Conferir com o saldo real, mais abaixo"), "sem saldo: " + await p.texto("#v-mes .qmtxt"));
  },
  "2.2: virada do mês com o app aberto mostra o mês novo no Início": async (p) => {
    await p.injetar(`(() => { const R = Date; window.__T = new R(2027, 2, 31, 12).getTime();
      class D extends R { constructor(...a) { if (a.length) super(...a); else super(window.__T); } static now() { return window.__T; } } window.Date = D;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => !!window.__oculto }); })();`);
    await p.recarregar();
    await comPessoas(p, baseSaldo({ fixos: [FIXO22({ dia: 31, desde: "2027-03" })], compras: [] }));
    await p.aba("inicio");
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "março", "31/03: o Início mostra março");
    igual(await p.avaliar(() => !!document.querySelector("#mesContas .n-avisoc")), false, "31/03: o Aluguel ainda está a pagar, sem aviso");
    await p.aba("mes");
    certo(await p.visivel("#mesContas"), "a lista das contas está visível no Mês");
    igual(await p.avaliar(() => !!document.querySelector("#mesContas .n-avisoc")), false, "31/03: sem aviso também no Mês");
    await p.aba("inicio");
    const virar = () => p.avaliar(() => {
      window.__oculto = true; document.dispatchEvent(new Event("visibilitychange"));
      window.__T = new Date(2027, 3, 1, 9).getTime();
      window.__oculto = false; document.dispatchEvent(new Event("visibilitychange"));
    });
    await virar(); await p.espera(300);
    igual((await p.texto("#inResumo .n-mes")).toLowerCase(), "abril", "01/04: o Início passa para abril");
    certo((await p.texto("#mesContas .n-avisoc")).includes("1 conta venceu e foi considerada paga"), "o aviso das consideradas de março: " + await p.texto("#mesContas"));
    await p.aba("mes");
    certo((await p.texto("#mesContas .n-avisoc")).includes("1 conta venceu e foi considerada paga"), "o aviso também no Mês: " + await p.texto("#mesContas"));
    await p.clicar('#mesContas [data-act="ini-ok"]');
    await p.avaliar(() => { window.__oculto = true; document.dispatchEvent(new Event("visibilitychange")); window.__oculto = false; document.dispatchEvent(new Event("visibilitychange")); });
    await p.espera(200);
    igual(await p.avaliar(() => !!document.querySelector("#mesContas .n-avisoc")), false, "depois do Ok, voltar ao app não traz o aviso de novo");
    igual(await p.texto("#mesLabel"), "Abril de 2027", "o Mês que seguia o mês de hoje também passa");
  },
  "2.2: Início novo cabe nas telas (prints)": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, { caixinhas: [{ id: "casa", nome: "Casa e contas", cor: "#9C9BF5" }, { id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "dia", nome: "Dia a dia", cor: "#8FD3B4" }],
      limitesPadrao: { casa: 2400, lazer: 500, dia: 600 }, cartaoNoPlanoDesde: "2027-03", cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }],
      compras: [COMPRA22({ caixinha: "lazer", partes: undefined, valorParcela: 140 })],
      fixos: [FIXO22({ caixinha: "casa", valor: 1200, dia: 5, desde: "2027-03" }), FIXO22({ id: "f2", desc: "Telefone", caixinha: "casa", valor: 150, dia: 8, desde: "2027-03" }), FIXO22({ id: "f3", desc: "Streaming com nome comprido de verdade", caixinha: "casa", valor: 110, dia: 12, desde: "2027-03" })],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 80, descricao: "Mercado", caixinha: "dia", forma: "Pix", data: "2027-03-02", criado: 1 }], saldoInicial: 3000, entradas: [ENTRADA(4000, "2027-03-01")] } } });
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-06" }));
    for (const [w, h] of [[360, 780], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("ajustes/aparencia");
      for (const [tema, id] of [["escuro", "noite"], ["claro", "dia"]]) {
        await p.clicar('#temaBox [data-tm="usar"][data-id="' + id + '"]'); await p.aba("inicio"); await p.espera(300);
        const r = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth,
            fora: [...document.querySelectorAll("#v-inicio .n-bloco, #inProx, #inProx .n-prox-l")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className) }));
        certo(r.sobra <= 0 && r.fora.length === 0, `Início passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
        await p.print(`2-2-inicio-${tema}-${w}`, true);
        await p.aba("mes"); await p.espera(300);
        const m = await p.avaliar(() => { const cartao = document.querySelector("#mesResumo .n-resumo").getBoundingClientRect(), na = document.querySelector("#mesNaConta").getBoundingClientRect();
          return { sobra: document.documentElement.scrollWidth - innerWidth,
            fora: [...document.querySelectorAll("#mesContas .n-conta, #mesContas .n-avisoc")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className),
            naConta: na.width > 0 && na.left >= cartao.left - 1 && na.right <= cartao.right + 1 }; });
        certo(m.naConta, `a linha "na conta" sai do cartão em ${w}px (${tema})`);
        certo(m.sobra <= 0 && m.fora.length === 0, `Mês passa da largura em ${w}px (${tema}): ` + JSON.stringify(m));
        await p.print(`2-3-mes-contas-${tema}-${w}`);
      }
    }
  },
});
/* 2.2 (tarefa 7): folha da caixinha (o que pesou, o limite do mês, o já comprometido no mês seguinte) */
const abertaCx = (p) => p.avaliar(() => { const e = document.querySelector("#folhaCx"); return !!e && !e.hidden; });
const CX7 = (extra = {}) => Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ partes: undefined })],
  meses: { "2027-03": { gastos: [{ id: "g1", valor: 50, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 }] } } }, LAZER, extra);
Object.assign(TESTES, {
  "2.2: tocar na caixinha muda o limite só deste mês": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CX7());
    await p.aba("inicio");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    igual(await abertaCx(p), true, "tocar na caixinha do Início abre a folha");
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "500", "o limite do mês vem preenchido");
    await p.digitar("#cLim", "300");
    await enviar(p, "#fCaixa");
    igual(await abertaCx(p), false, "salvar fecha a folha");
    const g = await guardado(p);
    igual(JSON.stringify(g.meses["2027-03"].limites), JSON.stringify({ lazer: 300 }), "o ajuste fica só em março");
    igual(g.limitesPadrao.lazer, 500, "o padrão não muda");
    igual(g.meses["2027-04"] && g.meses["2027-04"].limites, undefined, "abril não ganha ajuste");
    igual((await gastoDe(p, "2027-03"))[1], 300 - 150, "março: limite 300 menos Cinema e a parcela");
    igual((await gastoDe(p, "2027-04"))[1], 500 - 100, "abril segue o padrão (500)");
    // no Mês: tocar na caixinha abre a mesma folha; "padrão" muda os meses sem ajuste
    await p.clicar('#mesBoxes .box[data-cx="lazer"] [data-act="cx-abrir"]');
    igual(await abertaCx(p), true, "o Mês também abre a folha");
    await p.clicar("#folhaCx .folha-fundo");
    await p.clicar('#mesBoxes .box[data-cx="lazer"] .left');
    igual(await abertaCx(p), true, "tocar no cartão da caixinha no Mês abre a folha");
    await p.clicar("#cS2 + label"); await p.digitar("#cLim", "700"); await enviar(p, "#fCaixa");
    const g2 = await guardado(p);
    igual(g2.limitesPadrao.lazer, 700, "o padrão muda");
    igual(JSON.stringify(g2.meses["2027-03"].limites), JSON.stringify({ lazer: 300 }), "março mantém o ajuste dele");
    igual((await gastoDe(p, "2027-04"))[1], 700 - 100, "abril usa o novo padrão");
  },
  "2.2: folha da caixinha mostra o já comprometido no mês seguinte": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CX7());
    await p.aba("inicio");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    const t = await p.texto("#folhaCx");
    certo(t.includes("Lazer") && t.includes("Cinema") && t.includes("Fone · parcela 1/3"), "o que pesou: " + t);
    certo(t.includes("já tem R$ 100,00 em abril"), "o mês seguinte: " + t);
    await p.clicar('#folhaCx [data-act="cx-fechar"]');
    await p.clicar('#inResumo [data-act="ini-next"]'); await p.clicar('#inResumo [data-act="ini-next"]'); await p.clicar('#inResumo [data-act="ini-next"]');
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    const t2 = await p.texto("#folhaCx");
    certo(t2.includes("nada em julho") && t2.includes("Nada pesou"), "mês sem nada: " + t2);
  },
  "2.2: voltar do Android fecha a folha da caixinha": { nativo: true, fn: async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CX7());
    await p.aba("inicio");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    igual(await abertaCx(p), true, "abriu");
    await p.avaliar(() => { window.__nativo.voltar(); }); await p.espera(350);
    igual(await abertaCx(p), false, "o voltar fecha a folha");
    igual(await p.abaAtual(), "inicio", "e continua no Início");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    await tecla(p, "Escape"); await p.espera(300);
    igual(await abertaCx(p), false, "o Esc fecha");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    await p.clicar("#folhaCx .folha-fundo");
    igual(await abertaCx(p), false, "o fundo fecha");
    igual(await p.avaliar(() => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.cx), "lazer", "o foco volta para a caixinha");
  } },
  // 2.3: os Últimos gastos saíram do Início; os lançamentos ficam na lista do Mês, que segue o mês do Início
  "2.3: lançamentos do mês na lista do Mês (eram os Últimos gastos do Início)": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CX7({ meses: { "2027-03": { gastos: [
      { id: "g1", valor: 50, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 },
      { id: "g2", valor: 99, descricao: "Aluguel futuro", caixinha: "lazer", forma: "Pix", data: "2027-03-25", criado: 2 }] },
      "2027-04": { gastos: [{ id: "g3", valor: 70, descricao: "Compra de abril", caixinha: "lazer", forma: "Pix", data: "2027-04-15", criado: 3 }] } } }));
    await p.aba("inicio");
    igual(await p.avaliar(() => !!document.querySelector("#v-inicio #inUltimos")), false, "os últimos gastos não ficam no Início");
    await p.aba("mes"); await abrirLancT(p);
    const t = await p.texto("#mesLista");
    // a lista do Mês é a do mês inteiro, por dia: o lançamento de data futura aparece no dia dele, depois de hoje (no topo, a mais recente)
    certo(t.includes("Cinema") && t.includes("Aluguel futuro"), "o mês inteiro: " + t);
    certo(t.indexOf("Aluguel futuro") < t.indexOf("Cinema") && t.slice(0, t.indexOf("Aluguel futuro")).includes("25/03"), "o futuro fica no dia dele: " + t);
    await p.aba("inicio"); await p.clicar('#inResumo [data-act="ini-next"]'); // mês futuro: o lançamento com data futura aparece quando se olha aquele mês
    await p.aba("mes"); await abrirLancT(p);
    const t3 = await p.texto("#mesLista");
    certo(t3.includes("Compra de abril"), "mês futuro mostra o lançamento: " + t3);
    // mês passado: todos os lançamentos aparecem, inclusive os do fim do mês
    await comPessoas(p, CX7({ meses: { "2027-02": { gastos: [
      { id: "g1", valor: 50, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-02-02", criado: 1 },
      { id: "g2", valor: 99, descricao: "Fim do mês", caixinha: "lazer", forma: "Pix", data: "2027-02-27", criado: 2 }] } } }));
    await p.aba("inicio"); await p.clicar('#inResumo [data-act="ini-prev"]');
    await p.aba("mes"); await abrirLancT(p);
    const t2 = await p.texto("#mesLista");
    certo(t2.includes("Cinema") && t2.includes("Fim do mês"), "mês passado mostra tudo: " + t2);
  },
  "2.2: Padrão na folha da caixinha não leva o ajuste do mês": async (p) => {
    await fixarHoje(p, "2027-03-10");
    // março tem ajuste em duas caixinhas (Lazer e Dia a dia) e abril tem outro ajuste de Lazer: o Voltar só pode tirar o de Lazer em março
    await comPessoas(p, CX7({ caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "dia", nome: "Dia a dia", cor: "#8FD3B4" }], limitesPadrao: { lazer: 500, dia: 600 },
      meses: { "2027-03": { limites: { lazer: 300, dia: 250 }, gastos: [] }, "2027-04": { limites: { lazer: 420 }, gastos: [] } } }));
    await p.aba("inicio");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]');
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "300", "o campo vem com o limite do mês");
    certo((await p.texto("#folhaCx")).includes("Este mês tem limite próprio de R$ 300,00"), "o aviso fixo: " + await p.texto("#folhaCx"));
    igual(await p.visivel('#folhaCx [data-act="cx-padrao-mes"]'), true, "o botão aparece");
    await p.clicar("#cS2 + label");
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "500", "Padrão traz o limite padrão, não o do mês");
    igual(await p.texto("#cLimRot"), "Limite padrão (R$)", "o rótulo diz que é o padrão");
    await p.clicar("#cS1 + label");
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "300", "Só este mês volta ao valor do mês");
    igual(await p.texto("#cLimRot"), "Limite de março (R$)", "o rótulo volta ao mês");
    await p.clicar("#cS2 + label"); await enviar(p, "#fCaixa"); // salvar sem mexer: o padrão continua 500
    const g = await guardado(p);
    igual(g.limitesPadrao.lazer, 500, "o ajuste do mês não virou padrão");
    igual(JSON.stringify(g.meses["2027-03"].limites), JSON.stringify({ lazer: 300, dia: 250 }), "o ajuste do mês continua");
    await p.clicar('#inCx .n-bloco[data-cx="lazer"]'); await p.clicar('#folhaCx [data-act="cx-padrao-mes"]');
    const g2 = await guardado(p);
    igual(JSON.stringify(g2.meses["2027-03"].limites), JSON.stringify({ dia: 250 }), "só o ajuste de Lazer em março saiu; o de Dia a dia no mesmo mês ficou");
    igual(JSON.stringify(g2.meses["2027-04"].limites), JSON.stringify({ lazer: 420 }), "o ajuste de Lazer em abril ficou");
    igual(g2.limitesPadrao.lazer, 500, "o padrão não mudou");
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "500", "a folha mostra o padrão");
    igual(await p.visivel('#folhaCx [data-act="cx-padrao-mes"]'), false, "sem ajuste, o aviso e o botão somem");
    igual((await gastoDe(p, "2027-03"))[1], 500 - 100, "março voltou a 500 (menos a parcela)");
  },
  "2.2: resumo falado do ritmo nos Gráficos diz dia a dia": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CX7({ fixos: [FIXO22({ caixinha: "lazer", valor: 200, dia: 5, desde: "2027-03" })] }));
    await p.aba("graficos");
    const r = await p.avaliar(() => document.querySelector("#gRitmo").getAttribute("aria-label") || (document.querySelector("#gRitmo [role=img]") || {}).ariaLabel || document.querySelector("#gRitmo").textContent);
    certo(/dia a dia/.test(r) && !/limite do mês de/.test(r), "o resumo: " + r);
  },
  "2.2: folha da caixinha cabe nas telas (prints)": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CX7({ caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "dia", nome: "Dia a dia", cor: "#8FD3B4" }], limitesPadrao: { lazer: 500, dia: 600 },
      meses: { "2027-03": { gastos: [
        { id: "g1", valor: 50, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 },
        { id: "g2", valor: 35, descricao: "Almoço com nome bem comprido para testar a quebra", caixinha: "lazer", forma: "Débito", data: "2027-03-04", criado: 2 },
        { id: "g3", valor: 120, descricao: "Livros", caixinha: "lazer", forma: "Pix", data: "2027-03-08", criado: 3 }] } } }));
    for (const [w, h] of [[360, 780], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("inicio");
      for (const [tema, id] of [["escuro", "noite"], ["claro", "dia"]]) {
        await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="' + id + '"]'); await p.aba("inicio"); await p.espera(300);
        await p.clicar('#inCx .n-bloco[data-cx="lazer"]'); await p.espera(500);
        const r = await p.avaliar(() => { const c = document.querySelector("#fCaixa").getBoundingClientRect(); return { sobra: document.documentElement.scrollWidth - innerWidth, fora: c.right > innerWidth + 1 || c.left < -1,
          corta: [...document.querySelectorAll("#fCaixa *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => e.className || e.tagName) }; });
        certo(r.sobra <= 0 && !r.fora && r.corta.length === 0, `a folha passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
        await p.print(`2-2-folha-caixa-${tema}-${w}`, true);
        await p.clicar('#folhaCx [data-act="cx-fechar"]');
      }
      await p.aba("mes"); await p.espera(300); await p.print(`2-2-mes-caixinhas-${w}`, true);
    }
  },
  /* 2.2 (tarefa 8): aba Cartão com parcelas e assinaturas em listas próprias e o pagamento da fatura */
  "2.2: assinaturas têm lista própria com o total por mês": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [
      COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 50, parcelas: 0, inicio: "2027-01", partes: undefined }),
      COMPRA22({ id: "a2", desc: "Música", valorParcela: 20, parcelas: 0, inicio: "2027-02", partes: [{ p: "", v: 10 }, { p: "Ana", v: 10 }] }),
      COMPRA22({ id: "a3", desc: "Revista", valorParcela: 30, parcelas: 0, inicio: "2026-06", fim: "2027-01", partes: undefined }),
      COMPRA22({ id: "c1", desc: "Fone", partes: undefined })] }, LAZER));
    await abrirT(p, "dAssin"); await abrirT(p, "dParcelas");
    const ass = await p.texto("#cartAssin"), par = await p.texto("#cartParcelas");
    certo((await p.texto("#sumAssin")).includes("R$ 60,00 por mês"), "o resumo soma só a sua parte das ativas (50 + 10): " + await p.texto("#sumAssin"));
    certo(ass.includes("Streaming") && ass.includes("Música"), "as assinaturas ativas estão na lista: " + ass);
    certo(!ass.includes("Fone") && !par.includes("Streaming") && !par.includes("Música"), "parcela e assinatura não se misturam");
    igual(await p.avaliar(() => !!document.querySelector("#cartAssin details") && !document.querySelector("#cartAssin details").open), true, "as encerradas ficam num bloco fechado");
    certo(ass.includes("Revista"), "a encerrada continua achável (para reativar): " + ass);
    igual(await p.avaliar(() => !!document.querySelector("#dCompras, #fCompra, #comprasList")), false, "a lista única e o formulário antigo saíram");
    await verCompraT(p, "a1"); await p.clicar('#folhaCompra [data-act="ass-end"]');
    certo((await p.texto("#sumAssin")).includes("R$ 10,00 por mês"), "encerrar tira do total: " + await p.texto("#sumAssin"));
  },
  "2.2: parcelas mostram quando acabam": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [
      COMPRA22(),
      COMPRA22({ id: "c2", desc: "Presente da Ana", parcelas: 10, partes: [{ p: "Ana", v: 100 }] }),
      COMPRA22({ id: "c3", desc: "Jogo antigo", parcelas: 2, inicio: "2026-10", partes: undefined })] }, LAZER));
    await abrirT(p, "dParcelas");
    const par = await p.texto("#cartParcelas");
    certo(par.includes("acaba em mai/27") && par.includes("1/3") && par.includes("Lazer") && await p.visivel('#cartParcelas [data-act="ver-compra"][data-id="c1"]'), "a linha da parcela (que abre a compra): " + par);
    certo((await p.texto("#sumParcelas")).includes("acabam em mai/27"), "o resumo traz a última das SUAS (a da Ana, em dez/27, não conta): " + await p.texto("#sumParcelas"));
    igual(await p.avaliar(() => { const d = document.querySelector("#cartParcelas details"); return !!d && !d.open && d.textContent.includes("Jogo antigo"); }), true, "a quitada fica no ver quitadas fechado");
    igual(await p.avaliar(() => document.querySelector("#cartParcelas .list").textContent.includes("Jogo antigo")), false, "e não na lista aberta");
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.avaliar(() => document.querySelector("#gDesc").value), "Fone", "Editar abre a compra na folha");
    await tecla(p, "Escape"); await p.espera(300);
    // o nome do cartão aparece na linha da parcela no Mês
    await p.aba("mes"); await abrirLancT(p);
    certo((await p.texto("#mesLista")).includes("Fone · parcela 1/3") && /Lazer · Crédito · Nubank/.test(await p.texto("#mesLista")), "o Mês mostra o cartão na linha de baixo: " + await p.texto("#mesLista"));
  },
  "2.2: registrar pagamento pelo Cartão marca a conta": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [COMPRA22()] }, LAZER));
    const bt = '#cartFaturas [data-act="cart-pagar"][data-id="c:k1"]';
    certo((await p.texto(bt)).includes("Registrar pagamento"), "a fatura tem o botão: " + await p.texto("#cartFaturas"));
    await p.clicar(bt);
    certo(await p.visivel("#folhaPag"), "a folha de pagamento abre");
    certo(/R\$ 40,00 de terceiros ainda a receber/.test(await p.texto("#folhaPag")), "diz o que ainda falta receber: " + await p.texto("#folhaPag"));
    await enviar(p, "#fPag");
    igual(JSON.stringify((await guardado(p)).meses["2027-03"].contas["c:k1"]), JSON.stringify({ pago: "2027-03-06", valor: 100 }), "gravou a marca da fatura com o valor pago");
    igual(await p.visivel("#folhaPag"), false, "a folha fecha");
    certo((await p.texto("#cartFaturas")).includes("✓ paga em 06/03"), "a fatura mostra paga: " + await p.texto("#cartFaturas"));
    igual(await p.avaliar(() => document.activeElement && document.activeElement.dataset.id), "c:k1", "o foco volta para a mesma fatura");
    // pelo Cartão dá para corrigir: abrir de novo e desfazer
    await p.clicar(bt); await p.clicar('#folhaPag [data-act="pag-desfazer"]');
    certo(!(await p.texto("#cartFaturas")).includes("✓ paga em"), "desfeita: " + await p.texto("#cartFaturas"));
    // o atalho leva a quem te deve
    await p.clicar(bt); await p.clicar('#folhaPag [data-act="pag-pessoas"]'); await p.espera(400);
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "cartTerceiros", "o atalho leva a Quem te deve nesta fatura");
    igual(await p.avaliar(() => document.querySelector("#dPessoas").open), false, "sem abrir Pessoas");
    certo(await p.visivel("#cartTerceiros"), "Quem te deve fica aberto e à vista");
    igual(await p.visivel("#folhaPag"), false, "e fecha a folha");
    // quem já recebeu tudo não aparece no aviso
    await p.avaliar(() => { document.querySelector('#cartTerceiros [data-act="rec-toggle"]').click(); });
    await p.clicar(bt);
    certo(!(await p.texto("#folhaPag")).includes("ainda a receber"), "sem terceiros a receber, sem aviso: " + await p.texto("#folhaPag"));
  },
  "2.2: parcela futura diz quando começa e o total não conta assinatura futura": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [
      COMPRA22({ id: "c1", desc: "Sofá", parcelas: 4, inicio: "2027-04", partes: undefined }),
      COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 50, parcelas: 0, inicio: "2027-03", partes: undefined }),
      COMPRA22({ id: "a2", desc: "Futura", valorParcela: 30, parcelas: 0, inicio: "2027-05", partes: undefined }),
      COMPRA22({ id: "a3", desc: "Torta", valorParcela: 20, parcelas: 0, inicio: "2027-03", partes: [{ p: "Ana", v: 35 }] })] }, LAZER));
    await abrirT(p, "dParcelas"); await abrirT(p, "dAssin");
    const par = await p.texto("#cartParcelas"), ass = await p.texto("#cartAssin");
    certo(par.includes("começa em abr/27") && !par.includes("0/4"), "parcela futura: " + par);
    certo((await p.texto("#sumAssin")).endsWith("R$ 50,00 por mês"), "a futura não entra no total e a parte negativa vira zero: " + await p.texto("#sumAssin"));
  },
  "2.2: apagar cartão avisa que as parcelas saem das caixinhas": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ partes: undefined })],
      cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }, { id: "k2", nome: "Inter", fecha: 1, vence: 10 }] }, LAZER));
    await p.avaliar(() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); s.compras.push({ id: "c9", cartao: "k2", desc: "Livro", valorParcela: 30, parcelas: 1, inicio: "2027-03", caixinha: "lazer", dono: "" });
      s.meses = { "2027-03": { gastos: [], contas: { "c:k1": { pago: "2027-03-09", valor: 100 } } } }; localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); });
    await p.recarregar(); await p.aba("cartao");
    igual((await gastoDe(p, "2027-03"))[0], 130, "antes: as duas compras pesam em Lazer");
    await p.aba("cartao");
    await p.avaliar(() => { document.querySelector("#dCartoes").open = true; });
    await p.clicar('#cartList [data-act="del-cartao"]');
    const aviso = await p.texto("#cartList");
    certo(aviso.includes("as parcelas saem das caixinhas de todos os meses") && aviso.includes("faturas que já venceram continuam") && aviso.includes("consideradas pagas ficam marcadas"), "o aviso diz a verdade: " + aviso);
    igual((await guardado(p)).compras.length, 2, "o primeiro toque não apaga");
    await p.clicar('#cartList [data-act="del-cartao"]');
    const s = await guardado(p);
    igual(JSON.stringify(s.cartoes.map((c) => c.id)) + JSON.stringify(s.compras.map((c) => c.id)), '["k2"]["c9"]', "o segundo apaga o cartão e só as compras dele");
    igual(JSON.stringify(s.meses["2027-03"].contas), JSON.stringify({ "c:k1": { pago: "2027-03-09", valor: 100 } }), "a marca do pagamento fica");
    igual((await gastoDe(p, "2027-03"))[0], 30, "depois: só a compra do outro cartão pesa");
  },
  "2.2: Cartão com parcelas e assinaturas cabe nas telas (prints)": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana Beatriz de Souza Lima", cor: "#C9A6F5" }], compras: [
      COMPRA22({ desc: "Presente com nome bem comprido para testar a quebra", parcelas: 10, partes: undefined }),
      COMPRA22({ id: "c2", desc: "Fone", valorParcela: 40, parcelas: 6, partes: undefined }),
      COMPRA22({ id: "c3", desc: "Jogo antigo", parcelas: 2, inicio: "2026-10", partes: undefined }),
      COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 44.9, parcelas: 0, inicio: "2027-01", partes: undefined }),
      COMPRA22({ id: "a2", desc: "Música dividida", valorParcela: 20, parcelas: 0, inicio: "2027-02", partes: [{ p: "", v: 10 }, { p: "Ana Beatriz de Souza Lima", v: 10 }] })] }, LAZER));
    for (const [w, h] of [[360, 780], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("cartao"); await abrirT(p, "dParcelas"); await abrirT(p, "dAssin"); await p.espera(300);
      const r = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth,
        corta: [...document.querySelectorAll("#cartParcelas *, #cartAssin *, #cartFaturas *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => e.className || e.tagName) }));
      certo(r.sobra <= 0 && r.corta.length === 0, `o Cartão passa da largura em ${w}px: ` + JSON.stringify(r));
      await p.print(`2-2-cartao-${w}`, true);
    }
  },
});

/* ---------- 2.2 (tarefa 9): arrumar para a 2.2 ---------- */
// quem vem da 2.1: compras sem caixinha, gastos lançados como Crédito fora da fatura e fixos no crédito. Nada muda sem a pessoa tocar.
const DUAS = { caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A" }, { id: "casa", nome: "Casa", cor: "#9C9BF5" }], limitesPadrao: { lazer: 500, casa: 500 } };
const VELHA = (id, extra = {}) => Object.assign({ id, cartao: "k1", desc: "Fone", valorParcela: 100, parcelas: 3, inicio: "2027-02", dono: "", criado: 1 }, extra);
const GCRED = (id, valor, data, extra = {}) => Object.assign({ id, valor, descricao: "Jogo", caixinha: "lazer", forma: "Crédito", data, criado: 1 }, extra);
// 2.4: o Arrumar do Início é uma linha que abre: abre (se for a linha fechada) e confere o conteúdo à vista antes de ler
const abrirArrT = async (p) => { const e = await p.avaliar(() => { const l = document.querySelector("#inArrumar .n-arr-linha1"); return l ? l.getAttribute("aria-expanded") : null; });
  if (e === "false") await p.clicar("#inArrumar .n-arr-linha1");
  certo(await p.visivel(e === null ? "#inArrumar" : "#inArrCorpo"), "o Arrumar do Início à vista"); };
const pend = (p) => p.avaliar(() => { const r = window.__cx.pendenciasArrumar(); return { semCx: r.semCx.map((c) => c.id), credito: r.credito.map((g) => [g.id, g.parece]), fixos: r.fixosCredito.map((f) => f.id), antes: r.antes, agora: r.agora }; });
// um estado da 2.1 com todas as listas preenchidas (tabelas = as de fábrica, lidas de uma abertura antes)
const ESTADO21 = (tabelas) => ({
  v: 1, onboarded: true, guiaVisto: true, taxaRef: 12.5, tabelas,
  caixinhas: [{ id: "lazer", nome: "Lazer", cor: "#E3C98A", ajuda: "Saídas e hobbies" }, { id: "casa", nome: "Casa", cor: "#9C9BF5", ajuda: "", icone: "casa" }],
  limitesPadrao: { lazer: 500, casa: 800 }, formas: ["Pix", "Débito", "Crédito", "Dinheiro", "Vale"],
  cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }, { id: "k2", nome: "Inter", fecha: 20, vence: 5 }],
  compras: [VELHA("c1"), VELHA("c2", { desc: "Streaming", valorParcela: 30, parcelas: 0, inicio: "2027-01", criado: 2 }),
    VELHA("c3", { desc: "Mercado", valorParcela: 50, parcelas: 2, inicio: "2027-03", partes: [{ p: "", v: 20 }, { p: "Ana", v: 30 }], criado: 3 }),
    VELHA("c4", { cartao: "k2", desc: "Revista", valorParcela: 20, parcelas: 0, inicio: "2026-10", fim: "2027-02", criado: 4 }),
    VELHA("c5", { desc: "Livro da Ana", valorParcela: 40, parcelas: 1, inicio: "2027-03", dono: "Ana", criado: 5 })],
  recebidos: { "2027-03": { Ana: true } },
  fixos: [{ id: "f1", desc: "Internet", valor: 100, caixinha: "casa", forma: "Pix", dia: 5, desde: "2027-02", pulados: [] },
    { id: "f2", desc: "Música", valor: 25, caixinha: "lazer", forma: "Crédito", dia: 8, desde: "2027-02", pulados: [] }],
  pessoas: [{ nome: "Ana", cor: "#C9A6F5" }, { nome: "Leo" }],
  dividas: [{ id: "d1", pessoa: "Leo", desc: "Pizza", valor: 35, data: "2027-03-02", recebido: false }],
  metas: [{ id: "m1", nome: "Reserva", alvo: 6000, atual: 1500, aporte: 300, taxa: 12.5, onde: "Banco" }],
  meses: {
    "2027-02": { gastos: [GCRED("g1", 300, "2027-02-20"), { id: "x1", valor: 100, descricao: "Internet", caixinha: "casa", forma: "Pix", data: "2027-02-05", criado: 2, fixoId: "f1" },
      { id: "x2", valor: 25, descricao: "Música", caixinha: "lazer", forma: "Crédito", data: "2027-02-08", criado: 3, fixoId: "f2" }],
      entradas: [{ id: "e1", valor: 3000, descricao: "Salário", data: "2027-02-05", criado: 1 }], saldoInicial: 200 },
    "2027-03": { gastos: [GCRED("g2", 55, "2027-03-03"), { id: "g3", valor: 42.5, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-04", criado: 4 },
      { id: "x3", valor: 100, descricao: "Internet", caixinha: "casa", forma: "Pix", data: "2027-03-05", criado: 5, fixoId: "f1" },
      { id: "x4", valor: 25, descricao: "Música", caixinha: "lazer", forma: "Crédito", data: "2027-03-08", criado: 6, fixoId: "f2" }],
      entradas: [{ id: "e2", valor: 3000, descricao: "Salário", data: "2027-03-05", criado: 7 }], limites: { lazer: 650 } },
  },
});
Object.assign(TESTES, {
  "2.2: arrumar pede caixinha para compras antigas": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const compras = [VELHA("c1"), VELHA("c2", { desc: "Streaming", valorParcela: 30, parcelas: 0, inicio: "2026-10", criado: 2 }), VELHA("c3", { desc: "Quitada", parcelas: 2, inicio: "2026-10", criado: 3 }),
      VELHA("c4", { desc: "Mochila", valorParcela: 45, parcelas: 4, inicio: "2027-03", criado: 4 })];
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras }, DUAS));
    await p.aba("inicio");
    certo(await p.visivel("#inArrumar"), "o cartão Arrumar devia aparecer no Início");
    // 2.4: o Arrumar do Início é uma linha que abre; o conteúdo de antes fica dentro
    await p.clicar("#inArrumar .n-arr-linha1");
    certo(await p.visivel("#inArrCorpo") && await p.visivel('#inArrumar select[data-compra="c1"]'), "o conteúdo do Arrumar à vista");
    let txt = await p.texto("#inArrumar");
    certo(txt.includes("Arrumar o cartão no plano") && txt.includes("3 compras do cartão ainda sem caixinha: o plano não conta com elas"), "título e aviso: " + txt);
    certo(txt.includes("Fone") && txt.includes("Streaming") && txt.includes("Mochila") && !txt.includes("Quitada"), "lista só as ativas: " + txt);
    igual(canon((await guardado(p)).compras), canon(compras), "mostrar a sugestão não grava nada");
    igual(JSON.stringify((await pend(p)).semCx), JSON.stringify(["c1", "c2", "c4"]), "pendenciasArrumar().semCx");
    // uma de cada vez: só a compra tocada muda
    await escolher(p, '#inArrumar select[data-compra="c1"]', "casa");
    await p.clicar('#inArrumar [data-act="cx-escolher"][data-id="c1"]');
    let s = await guardado(p), c = (id) => s.compras.find((x) => x.id === id);
    igual(c("c1").caixinha, "casa", "a caixinha escolhida");
    igual(canon(Object.assign({}, c("c1"), { caixinha: undefined })), canon(compras[0]), "o resto da compra fica igual");
    igual(canon(c("c2")), canon(compras[1]), "a outra compra não muda");
    igual(canon(c("c3")), canon(compras[2]), "a quitada não muda");
    txt = await p.texto("#inArrumar");
    certo(txt.includes("2 compras do cartão ainda sem caixinha") && !txt.includes("Fone"), "depois de escolher: " + txt);
    // Agora não: o cartão some até surgir pendência nova; o aviso fica no Início e o Cartão continua com o conteúdo
    await p.clicar('#inArrumar [data-act="arrumar-depois"]'); await abrirArrT(p);
    txt = await p.texto("#inArrumar");
    certo(!txt.includes("Pôr todas em") && txt.includes("2 compras do cartão ainda sem caixinha"), "com Agora não fica só o aviso: " + txt);
    await p.aba("cartao");
    await p.clicar("#cartArrumar .n-arr-linha1");
    certo(await p.visivel("#cartArrCorpo") && (await p.texto("#cartArrCorpo")).includes("Streaming"), "o Cartão continua com o Arrumar: " + await p.texto("#cartArrumar"));
    await p.recarregar(); await p.aba("inicio"); await abrirArrT(p);
    certo(!(await p.texto("#inArrumar")).includes("Pôr todas em"), "abrir de novo não traz o cartão de volta sem pendência nova: " + await p.texto("#inArrumar"));
    await p.clicar('#inArrumar [data-act="arrumar-ver"]'); await abrirArrT(p);
    certo((await p.texto("#inArrumar")).includes("Pôr todas em"), "Escolher as caixinhas traz o cartão");
    // Pôr todas em…
    await escolher(p, "#inArrumar select[data-todas]", "lazer");
    await p.clicar('#inArrumar [data-act="cx-todas"]');
    s = await guardado(p);
    igual([c("c1").caixinha, c("c2").caixinha, c("c4").caixinha, "caixinha" in c("c3")].join("|"), "casa|lazer|lazer|false", "Pôr todas só mexe nas ativas sem caixinha");
    igual(canon(Object.assign({}, c("c4"), { caixinha: undefined })), canon(compras[3]), "e só na caixinha");
    certo(!(await p.visivel("#inArrumar")), "sem pendências o cartão some");
    await p.aba("cartao"); certo(!(await p.visivel("#cartArrumar")), "e some do Cartão");
    igual((await gastoDe(p, "2027-03"))[0], 75, "a assinatura e a Mochila passam a pesar em Lazer");
  },
  "2.2: gasto no crédito parecido com uma compra não oferece mover": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ inicio: "2027-04", partes: undefined })], meses: {
      "2027-01": { gastos: [GCRED("g0", 300, "2027-01-20")] },
      "2027-02": { gastos: [GCRED("g3", 100, "2027-02-20")] },
      "2027-03": { gastos: [GCRED("g1", 300, "2027-03-05", { descricao: "Fone" }), GCRED("g2", 100, "2027-03-06", { descricao: "Fone loja" }), GCRED("g4", 55, "2027-03-07"),
        GCRED("g5", 300, "2027-03-05", { forma: "Pix" }), GCRED("g6", 25, "2027-03-08", { fixoId: "f9" })] } } }, LAZER));
    const r = await pend(p);
    igual(JSON.stringify(r.credito.map((x) => x[0]).sort()), JSON.stringify(["g1", "g2", "g3", "g4"]), "só Crédito, sem fixo, do mês atual e do anterior");
    igual(canon(Object.fromEntries(r.credito)), canon({ g3: null, g1: "c1", g2: "c1", g4: null }), "parece: total ou parcela e a fatura pela data");
    await p.aba("inicio");
    await abrirArrT(p);
    const linha = (id) => p.texto('#inArrumar [data-gasto="' + id + '"]');
    for (const id of ["g1", "g2"]) {
      certo((await linha(id)).includes("parece ser a compra Fone"), "a linha diz de qual compra: " + await linha(id));
      igual(await p.avaliar((i) => !!document.querySelector('#inArrumar [data-act="mover-fatura"][data-id="' + i + '"]'), id), false, "não oferece mover em " + id);
    }
    for (const id of ["g3", "g4"]) igual(await p.avaliar((i) => !!document.querySelector('#inArrumar [data-act="mover-fatura"][data-id="' + i + '"]'), id), true, "oferece mover em " + id);
  },
  "2.2: mover para a fatura não conta duas vezes": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", meses: { "2027-03": {
      entradas: [{ id: "e1", valor: 2000, descricao: "Salário", data: "2027-03-01", criado: 1 }], gastos: [GCRED("g1", 80, "2027-03-05", { criado: 5 })] } } }, LAZER));
    const fim = (k) => p.avaliar((k) => window.__cx.naConta(k).fim, k);
    igual(JSON.stringify([(await gastoDe(p, "2027-03"))[0], (await gastoDe(p, "2027-04"))[0], await fim("2027-03"), await fim("2027-04")]), JSON.stringify([80, 0, 2000, 2000]), "antes: o gasto pesa em março e não sai da conta");
    await p.aba("inicio");
    await abrirArrT(p);
    certo((await p.texto('#inArrumar [data-gasto="g1"]')).includes("abril"), "a linha diz a fatura para onde vai: " + await p.texto('#inArrumar [data-gasto="g1"]'));
    await p.clicar('#inArrumar [data-act="mover-fatura"][data-id="g1"]');
    const s = await guardado(p);
    igual((s.meses["2027-03"].gastos || []).length, 0, "o gasto sai de março");
    igual(s.compras.length, 1, "uma compra no lugar");
    const c = s.compras[0];
    igual([c.cartao, c.desc, c.valorParcela, c.parcelas, c.inicio, c.caixinha, c.data, c.dono, c.criado].join("|"), ["k1", "Jogo", 80, 1, "2027-04", "lazer", "2027-03-05", "", 5].join("|"), "a compra com os dados do gasto");
    igual(JSON.stringify([(await gastoDe(p, "2027-03"))[0], (await gastoDe(p, "2027-04"))[0], await fim("2027-03"), await fim("2027-04")]), JSON.stringify([0, 80, 2000, 1920]), "depois: pesa uma vez, em abril, e sai da conta uma vez, na fatura");
    certo(!(await p.visivel("#inArrumar")), "sem mais nada, o cartão some");
  },
  "2.2: fixo no crédito vira assinatura": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const fx = { id: "f1", desc: "Streaming", valor: 40, caixinha: "lazer", forma: "Crédito", dia: 5, desde: "2027-02", pulados: [] };
    const fx2 = { id: "f2", desc: "Aluguel", valor: 300, caixinha: "lazer", forma: "Pix", dia: 5, desde: "2027-03", pulados: [] };
    const gfx = (k) => ({ id: "x" + k, valor: 40, descricao: "Streaming", caixinha: "lazer", forma: "Crédito", data: k + "-05", criado: 1, fixoId: "f1" });
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", fixos: [fx, fx2], meses: { "2027-02": { gastos: [gfx("2027-02")] },
      "2027-03": { gastos: [gfx("2027-03"), { id: "y1", valor: 300, descricao: "Aluguel", caixinha: "lazer", forma: "Pix", data: "2027-03-05", criado: 1, fixoId: "f2" }] } } }, LAZER));
    igual(JSON.stringify((await pend(p)).fixos), JSON.stringify(["f1"]), "só o fixo no crédito");
    await p.aba("inicio");
    await abrirArrT(p);
    certo((await p.texto("#inArrumar")).includes("Streaming"), "o fixo aparece: " + await p.texto("#inArrumar"));
    await p.clicar('#inArrumar [data-act="fixo-assinatura"][data-id="f1"]');
    const s = await guardado(p);
    igual(JSON.stringify(s.fixos.map((f) => f.id)), JSON.stringify(["f2"]), "o fixo sai");
    igual(s.compras.length, 1, "uma assinatura");
    const c = s.compras[0];
    igual([c.cartao, c.desc, c.valorParcela, c.parcelas, c.inicio, c.caixinha, c.dono].join("|"), ["k1", "Streaming", 40, 0, "2027-04", "lazer", ""].join("|"), "a assinatura parte do mês seguinte");
    igual(canon(s.meses["2027-02"].gastos), canon([gfx("2027-02")]), "o gasto de fevereiro fica");
    igual(canon(s.meses["2027-03"].gastos[0]), canon(gfx("2027-03")), "o de março também");
    for (const [k, g] of [["2027-03", 340], ["2027-04", 40], ["2027-05", 40]]) igual((await gastoDe(p, k))[0], g, "Lazer em " + k + " (o streaming conta uma vez: em março como gasto, depois como assinatura)");
    await p.recarregar();
    igual(Object.values((await guardado(p)).meses).flatMap((m) => m.gastos || []).filter((g) => g.fixoId === "f1").length, 2, "o fixo não volta a lançar");
    // no formulário de fixos, Crédito leva à assinatura
    await p.aba("mes"); await p.avaliar(() => { document.querySelector("#dFixos").open = true; });
    igual(await p.visivel("#xDica"), false, "sem a dica em Pix");
    await p.digitar("#xValor", "25"); await p.digitar("#xDesc", "Música");
    await escolher(p, "#xForma", "Crédito");
    certo(await p.visivel("#xDica") && (await p.texto("#xDica")).includes("Gasto fixo no crédito é uma assinatura"), "a dica: " + await p.texto("#xDica"));
    await p.clicar('#xDica [data-act="fixo-para-ass"]');
    certo(await p.visivel("#folhaGasto"), "abre a folha");
    igual(await p.avaliar(() => [document.querySelector("#gForma").value, document.querySelector("#gAss").checked, document.querySelector("#gValor").value, document.querySelector("#gDesc").value].join("|")), "Crédito|true|25|Música", "em Crédito, com Assinatura marcada e o que já foi digitado");
    certo(await p.visivel("#gCred"), "o grupo do cartão aparece");
  },
  "2.2: arrumar mostra o sobram antes e agora": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ valorParcela: 60, partes: undefined }), VELHA("c2", { valorParcela: 50, parcelas: 2, inicio: "2027-03" })],
      meses: { "2027-03": { gastos: [{ id: "g1", valor: 100, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 }, GCRED("g2", 20, "2027-03-03")] } } }, LAZER));
    let r = await pend(p);
    igual(r.antes + "|" + r.agora, "380|320", "antes sem as parcelas, agora com a que tem caixinha");
    await p.aba("inicio");
    await abrirArrT(p);
    let txt = await p.texto("#inArrumar");
    certo(/antes\s*R\$\s*380,00/.test(txt) && /agora\s*R\$\s*320,00/.test(txt), "o cartão mostra os dois: " + txt);
    certo(txt.includes("1 compra do cartão ainda sem caixinha: o plano não conta com ela"), "no singular: " + txt);
    certo(await p.avaliar(() => !!document.querySelector('#inArrumar [data-go="mes"][data-open="dLim"]')), "atalho para ajustar os limites");
    await escolher(p, '#inArrumar select[data-compra="c2"]', "lazer");
    await p.clicar('#inArrumar [data-act="cx-escolher"][data-id="c2"]');
    r = await pend(p);
    igual(r.antes + "|" + r.agora, "380|270", "escolher a caixinha entra no agora");
    txt = await p.texto("#inArrumar");
    certo(/agora\s*R\$\s*270,00/.test(txt), "a tela acompanha: " + txt);
  },
  "2.2: nada muda sem tocar": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, {});
    const tabelas = (await guardado(p)).tabelas;
    certo(tabelas && typeof tabelas === "object", "as tabelas de fábrica");
    const antes = ESTADO21(tabelas);
    await p.avaliar((e) => { localStorage.clear(); localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(e)); }, antes);
    await p.recarregar(); await p.aba("inicio"); await abrirArrT(p);
    certo((await p.texto("#inArrumar")).includes("Arrumar o cartão no plano"), "o cartão Arrumar aparece: " + await p.texto("#inArrumar"));
    // olhar tudo, sem tocar em nenhuma ação do Arrumar
    for (const t of ["inicio", "mes", "cartao", "graficos", "inicio"]) await p.aba(t);
    await p.clicar('#inArrumar [data-act="arrumar-depois"]');
    await p.recarregar();
    // algo que grava o estado inteiro (o Ok do aviso de contas): se algo tivesse mudado só na memória, iria junto agora
    await p.avaliar(() => window.__cx.avisoContasOk());
    const depois = await guardado(p);
    for (const k of Object.keys(antes)) igual(canon(depois[k]), canon(antes[k]), "o campo " + k + " mudou sem a pessoa tocar");
    igual(JSON.stringify(Object.keys(depois).filter((k) => !(k in antes)).sort()), JSON.stringify(["arrumarVisto", "avisoContas", "cartaoNoPlanoDesde"]), "campos novos (arrumarVisto vem do toque em Agora não)");
    igual(depois.cartaoNoPlanoDesde, "2027-03", "o mês de corte");
  },
  "2.2: dados de exemplo não pedem arrumar": async (p) => {
    await comExemplo(p); await p.aba("inicio");
    igual(await p.visivel("#inArrumar"), false, "o exemplo (compras sem caixinha e um gasto em Crédito) não é dado da pessoa");
    const r = await pend(p);
    igual(r.semCx.length + r.credito.length, 0, "pendências do exemplo");
  },
  "2.2: Arrumar cabe nas telas (prints)": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }, { id: "k2", nome: "Cartão do banco com nome comprido", fecha: 5, vence: 12 }],
      compras: [VELHA("c1", { desc: "Presente com nome bem comprido para testar a quebra" }), VELHA("c2", { desc: "Streaming", valorParcela: 44.9, parcelas: 0, inicio: "2027-01" }), COMPRA22({ id: "c3", inicio: "2027-04", partes: undefined })],
      fixos: [{ id: "f1", desc: "Academia", valor: 99.9, caixinha: "casa", forma: "Crédito", dia: 5, desde: "2027-03", pulados: [] }],
      meses: { "2027-03": { gastos: [GCRED("g1", 300, "2027-03-05", { descricao: "Fone" }), GCRED("g2", 55, "2027-03-07", { descricao: "Jogo com nome comprido para conferir a quebra" }),
        { id: "x1", valor: 99.9, descricao: "Academia", caixinha: "casa", forma: "Crédito", data: "2027-03-05", criado: 1, fixoId: "f1" }] } } }, DUAS));
    for (const [w, h] of [[360, 780], [1280, 800]]) {
      await p.tamanho(w, h); await p.recarregar(); await p.aba("inicio"); await abrirArrT(p); await p.espera(300);
      const r = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth,
        corta: [...document.querySelectorAll("#inArrumar *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => e.className || e.tagName) }));
      certo(r.sobra <= 0 && r.corta.length === 0, `o Arrumar passa da largura em ${w}px: ` + JSON.stringify(r));
      await p.print(`2-2-arrumar-${w}`, true);
      await p.aba("cartao"); await p.clicar("#cartArrumar .n-arr-linha1"); await p.espera(300);
      certo(await p.visivel("#cartArrCorpo"), "o Arrumar do Cartão abriu");
      const c = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth,
        corta: [...document.querySelectorAll("#cartArrumar *")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => e.className || e.tagName) }));
      certo(c.sobra <= 0 && c.corta.length === 0, `o Arrumar do Cartão passa da largura em ${w}px: ` + JSON.stringify(c));
      await p.print(`2-2-arrumar-cartao-${w}`, true);
    }
  },
});
/* ---------- 2.2.0: acertos da revisão final ---------- */
const agoraDe = (p, k) => p.avaliar((k) => window.__cx.naConta(k).agora, k);
// muda o estado guardado com fn(s) (roda na página; a página só vê o que está no texto da função)
const mexer = (p, fn) => p.avaliar(`() => { const s = JSON.parse(localStorage.getItem("caixinhas-orologia-v1")); (${fn})(s); localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(s)); }`);
Object.assign(TESTES, {
  "2.2: apagar caixinha com compras leva as compras": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ caixinha: "casa", partes: undefined })] }, DUAS));
    await p.aba("ajustes");
    await p.clicar('[data-act="cx-del"][data-i="1"]'); await p.clicar('[data-act="cx-del"][data-i="1"]');
    certo(await p.avaliar(() => !!document.querySelector("#cxmv")), "a caixinha com compra devia perguntar para onde levar");
    certo((await p.avaliar(() => document.querySelector("#cxmv").closest(".banner").textContent)).includes("1 compra no cartão"), "o painel conta a compra: " + await p.avaliar(() => document.querySelector("#cxmv").closest(".banner").textContent));
    await escolher(p, "#cxmv", "lazer"); await p.clicar('[data-act="cx-move-ok"]'); await p.clicar('[data-act="cx-save"]');
    await p.recarregar();
    const s = await guardado(p);
    igual(s.caixinhas.map((c) => c.id).join(",") + "|" + s.compras[0].caixinha, "lazer|lazer", "a compra foi para o destino");
    igual((await gastoDe(p, "2027-03"))[0], 100, "a compra pesa no destino depois de abrir de novo");
  },
  "2.2: compra com caixinha apagada continua pesando": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ caixinha: "sumiu", partes: undefined })] }, LAZER));
    await p.aba("mes");
    certo((await p.texto("#mesResumo .n-fatos")).includes("gasto R$ 100,00"), "a compra pesa no mês: " + await p.texto("#mesResumo .n-fatos"));
    await p.avaliar(() => window.__cx.avisoContasOk()); // algo que grava o estado inteiro
    igual((await guardado(p)).compras[0].caixinha, "sumiu", "a caixinha da compra não é apagada ao abrir");
  },
  "2.2: apagar o cartão não muda o na conta de um pagamento feito": async (p) => {
    await fixarHoje(p, "2027-03-12");
    await comPessoas(p, baseSaldo());
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-11" }));
    igual(JSON.stringify((await guardado(p)).meses["2027-03"].contas["c:k1"]), JSON.stringify({ pago: "2027-03-11", valor: 500 }), "marcar como paga grava o valor pago");
    const mar = await agoraDe(p, "2027-03"), abr = await agoraDe(p, "2027-04");
    igual(mar, 1500, "1000 + 2000 − Aluguel 1000 − fatura 500");
    await p.aba("cartao"); await p.avaliar(() => { document.querySelector("#dCartoes").open = true; });
    await p.clicar('#cartList [data-act="del-cartao"]'); await p.clicar('#cartList [data-act="del-cartao"]');
    igual((await guardado(p)).cartoes.length, 0, "o cartão foi apagado");
    igual(await agoraDe(p, "2027-03"), mar, "a fatura paga continua fora da conta em março");
    igual(await agoraDe(p, "2027-04"), abr, "e abril continua de onde março parou");
  },
  "2.2: apagar compra quitada não muda o na conta do mês atual": async (p) => {
    await fixarHoje(p, "2027-04-12");
    await comPessoas(p, baseSaldo({ compras: [COMPRA22({ valorParcela: 250, parcelas: 2, inicio: "2027-02", partes: undefined })] }));
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-10" }));
    const abr = await agoraDe(p, "2027-04");
    igual(abr, 750, "abril: 3000 − Aluguel e fatura de março (1250) − Aluguel de abril (1000)");
    await mexer(p, (s) => { s.compras = []; }); await p.recarregar();
    igual(await agoraDe(p, "2027-04"), abr, "a compra quitada saiu, o pagamento de março não");
  },
  "2.2: fatura considerada paga fica no na conta ao apagar o cartão, apagar a compra ou editá-la": async (p) => {
    // hoje 12/04: as faturas de março e de abril (250 cada, vencem dia 10) venceram sem marca: consideradas pagas
    const base = () => baseSaldo({ compras: [COMPRA22({ valorParcela: 250, parcelas: 2, inicio: "2027-03", caixinha: "a", partes: undefined })] });
    const marcas = async () => { const s = await guardado(p); return ["2027-03", "2027-04"].map((k) => JSON.stringify(((s.meses[k] || {}).contas || {})["c:k1"] || null)).join(" "); };
    const esperado = JSON.stringify({ pago: "2027-03-10", valor: 250 }) + " " + JSON.stringify({ pago: "2027-04-10", valor: 250 });
    // 1) apagar o cartão
    await fixarHoje(p, "2027-04-12");
    await comPessoas(p, base());
    const abr = await agoraDe(p, "2027-04");
    igual(abr, 500, "abril: 3000 − Aluguel e fatura de março (1250) − Aluguel e fatura de abril (1250)");
    await p.avaliar(() => { document.querySelector("#dCartoes").open = true; });
    await p.clicar('#cartList [data-act="del-cartao"]'); await p.clicar('#cartList [data-act="del-cartao"]');
    igual((await guardado(p)).cartoes.length, 0, "o cartão foi apagado");
    igual(await agoraDe(p, "2027-04"), abr, "apagar o cartão não muda o na conta de abril");
    igual(await marcas(), esperado, "as faturas consideradas pagas viram pagas pelo valor de antes");
    // 2) apagar a compra (o cartão fica)
    await comPessoas(p, base());
    await verCompraT(p, "c1");
    await p.clicar('#folhaCompra [data-act="del-compra"]'); await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual((await guardado(p)).compras.length, 0, "a compra foi apagada");
    igual(await agoraDe(p, "2027-04"), abr, "apagar a compra não muda o na conta de abril");
    igual(await marcas(), esperado, "as marcas guardam o valor de antes");
    const contas = await p.avaliar(() => window.__cx.contasDoMes("2027-03").filter((c) => c.id === "c:k1").length);
    igual(contas, 0, "com a fatura zerada, a conta some da lista (e o valor guardado entra uma vez só no na conta)");
    // 3) editar a compra mudando o valor das parcelas que já venceram
    await comPessoas(p, base());
    await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    await p.digitar("#gValor", "1000"); await enviar(p, "#fGasto");
    certo((await guardado(p)).compras[0].valorParcela !== 250, "a compra mudou: " + (await guardado(p)).compras[0].valorParcela);
    igual(await agoraDe(p, "2027-04"), abr, "editar a compra não muda o na conta de abril");
    igual(await marcas(), esperado, "as marcas guardam o valor de antes");
  },
  "2.2: valor pago acompanha a fatura": async (p) => {
    await fixarHoje(p, "2027-03-12");
    await comPessoas(p, baseSaldo());
    await p.aba("mes");
    await p.clicar('#mesContas [data-id="c:k1"]'); // considerada paga: abre a folha com o total
    igual(await p.avaliar(() => document.querySelector("#pValor").value), "500", "a folha vem com o total");
    await enviar(p, "#fPag");
    igual((await guardado(p)).meses["2027-03"].contas["c:k1"].valor, 500, "pagar pelo total grava o valor");
    const antes = await agoraDe(p, "2027-03");
    await mexer(p, (s) => { s.compras.push({ id: "c2", cartao: "k1", desc: "Jogo", valorParcela: 80, parcelas: 1, inicio: "2027-03", caixinha: "a", dono: "" }); });
    await p.recarregar(); await p.aba("mes");
    igual(await agoraDe(p, "2027-03"), antes, "a compra nova na fatura já paga não muda o que saiu da conta");
    certo((await linhaConta(p, "c:k1")).includes("faltou R$ 80,00"), "a lista mostra o que faltou: " + await linhaConta(p, "c:k1"));
    await p.clicar('#mesContas [data-id="c:k1"]');
    certo((await p.texto("#folhaPag")).includes("faltou R$ 80,00 da fatura"), "a folha mostra o que faltou: " + await p.texto("#folhaPag"));
    certo((await p.texto("#folhaPag")).includes("depois das contas"), "e explica o resto: " + await p.texto("#folhaPag"));
  },
  "2.2: compra já lançada como gasto na 2.1 não entra no Pôr todas": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [VELHA("c1", { inicio: "2027-03" }), VELHA("c2", { desc: "Mochila", valorParcela: 45, parcelas: 2, inicio: "2027-03", criado: 2 }),
      VELHA("c3", { desc: "Livro", valorParcela: 30, parcelas: 1, inicio: "2027-04", criado: 3 })],
      meses: { "2027-02": { gastos: [GCRED("g1", 300, "2027-02-20", { descricao: "Fone" })] } } }, DUAS));
    const ja = await p.avaliar(() => window.__cx.pendenciasArrumar().semCx.map((c) => c.id + ":" + (c.jaLancada ? c.jaLancada.k + "/" + c.jaLancada.gastoId : "-")).join(","));
    igual(ja, "c1:2027-02/g1,c2:-,c3:-", "a compra com gasto no crédito do mesmo valor (o total) em até dois meses antes");
    await p.aba("inicio");
    await abrirArrT(p);
    const linha = await p.avaliar(() => { const s = document.querySelector('#inArrumar select[data-compra="c1"]'); return s ? s.closest(".n-arr-linha").textContent.replace(/\s+/g, " ") : null; });
    certo(linha && linha.includes("parece já lançada como gasto em fevereiro"), "a linha avisa: " + linha);
    certo(await p.avaliar(() => { const s = document.querySelector('#inArrumar select[data-compra="c1"]'); return !!s && !!s.closest(".n-arr-linha").querySelector('[data-act="ed-gasto"][data-id="g1"]'); }), "a linha da compra deixa abrir o gasto");
    await escolher(p, "#inArrumar select[data-todas]", "lazer");
    await p.clicar('#inArrumar [data-act="cx-todas"]');
    const s = await guardado(p), c = (id) => s.compras.find((x) => x.id === id);
    igual(["caixinha" in c("c1"), c("c2").caixinha, c("c3").caixinha].join("|"), "false|lazer|lazer", "Pôr todas pula a que parece já lançada");
    certo(s.compras.every((x) => !("jaLancada" in x)), "a marca jaLancada não vai para os dados");
    igual((await gastoDe(p, "2027-03"))[0], 45, "março: só a Mochila pesa (o Fone já pesou como gasto em fevereiro)");
    await p.aba("inicio");
    await escolher(p, '#inArrumar select[data-compra="c1"]', "casa");
    await p.clicar('#inArrumar [data-act="cx-escolher"][data-id="c1"]');
    igual((await guardado(p)).compras.find((x) => x.id === "c1").caixinha, "casa", "pôr a caixinha mesmo assim continua possível, uma a uma");
  },
  "2.2: caixinha \"__proto__\" num backup não mexe no protótipo dos objetos": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ caixinha: "__proto__", partes: undefined })],
      meses: { "2027-03": { gastos: [GCRED("g1", 50, "2027-03-02", { caixinha: "__proto__", forma: "Pix" })] } } }, LAZER));
    await p.aba("inicio"); await p.aba("mes");
    const r = await p.avaliar(() => ({ limpo: !("gasto" in {}) && !("limite" in {}) && !("sobra" in {}), proto: Object.getOwnPropertyNames(Object.prototype).filter((n) => ["gasto", "limite", "sobra"].includes(n)).join(",") }));
    igual(r.limpo, true, "Object.prototype não ganhou campo: " + r.proto);
  },
  "2.2: gasto que uma compra já marca como lançado não oferece Mover para a fatura": async (p) => {
    // compra de abril (fatura pela data do gasto seria março): só a marca jaLancada liga os dois
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [VELHA("c1", { valorParcela: 300, parcelas: 1, inicio: "2027-04" })],
      meses: { "2027-02": { gastos: [GCRED("g1", 300, "2027-02-20", { descricao: "Fone" })] } } }, DUAS));
    const P = await p.avaliar(() => { const P = window.__cx.pendenciasArrumar(); return { ja: P.semCx.map((c) => c.id + ":" + (c.jaLancada ? c.jaLancada.gastoId : "-")).join(","), parece: P.credito.map((g) => g.id + ":" + g.parece).join(",") }; });
    igual(P.ja, "c1:g1", "a compra aponta para o gasto");
    igual(P.parece, "g1:c1", "o gasto conta como parece ser a compra");
    await p.aba("inicio");
    await abrirArrT(p);
    const linha = await p.avaliar(() => { const e = document.querySelector('#inArrumar [data-gasto="g1"]'); return e ? { txt: e.textContent.replace(/\s+/g, " "), mover: !!e.querySelector('[data-act="mover-fatura"]'), abrir: !!e.querySelector('[data-act="ed-gasto"]') } : null; });
    certo(linha && !linha.mover && linha.abrir && linha.txt.includes("parece ser a compra Fone"), "a linha do gasto não oferece mover: " + JSON.stringify(linha));
  },
  "2.2: Agora não vale até surgir pendência nova": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [VELHA("c1")] }, DUAS));
    await p.aba("inicio");
    await abrirArrT(p);
    certo((await p.texto("#inArrumar")).includes("Arrumar o cartão no plano"), "o cartão aparece");
    await p.clicar('#inArrumar [data-act="arrumar-depois"]');
    igual(JSON.stringify((await guardado(p)).arrumarVisto), JSON.stringify(["c1"]), "Agora não guarda o que já foi visto");
    await p.recarregar(); await p.aba("inicio"); await abrirArrT(p);
    let t = await p.texto("#inArrumar");
    certo(!t.includes("Arrumar o cartão no plano") && t.includes("1 compra do cartão ainda sem caixinha"), "abrir de novo fica só no aviso: " + t);
    await mexer(p, (s) => { s.fixos = [{ id: "f1", desc: "Música", valor: 25, caixinha: "lazer", forma: "Crédito", dia: 8, desde: "2027-03", pulados: [] }]; });
    await p.recarregar(); await p.aba("inicio"); await abrirArrT(p);
    t = await p.texto("#inArrumar");
    certo(t.includes("Arrumar o cartão no plano") && t.includes("Música"), "pendência nova traz o cartão de volta: " + t);
  },
  "2.2: compra só de terceiros não pede caixinha": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [VELHA("c1", { dono: "Ana" }),
      VELHA("c2", { desc: "Jantar", partes: [{ p: "Ana", v: 100 }] }), VELHA("c3", { desc: "Mochila" })] }, DUAS));
    igual(JSON.stringify((await pend(p)).semCx), JSON.stringify(["c3"]), "só a compra com parte sua");
    await p.aba("inicio");
    await abrirArrT(p);
    certo((await p.texto("#inArrumar")).includes("1 compra do cartão ainda sem caixinha"), "o aviso conta só ela: " + await p.texto("#inArrumar"));
  },
  "2.2: parte de terceiros maior que a parcela não vira gasto negativo": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ valorParcela: 20, parcelas: 0, partes: [{ p: "Ana", v: 35 }] }),
      COMPRA22({ id: "c2", desc: "Jogo", valorParcela: 50, parcelas: 1, partes: undefined })] }, LAZER));
    igual((await gastoDe(p, "2027-03"))[0], 50, "a parte negativa não desconta da caixinha");
    await p.aba("cartao");
    certo(/sua parte\s*R\$\s*50,00/.test(await p.texto("#cartResumo")), "a sua parte na fatura: " + await p.texto("#cartResumo"));
  },
  "2.2: editar compra sem cartão não cria gasto": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", cartoes: [], compras: [COMPRA22({ partes: undefined })] }, LAZER));
    await p.aba("mes"); await abrirLancT(p);
    await p.avaliar(() => document.querySelector('#mesLista [data-act="ed-parcela"]').click()); await p.espera(150);
    igual(await p.texto("#gHead"), "Editar compra no cartão", "abre a compra");
    const antes = await guardado(p);
    await enviar(p, "#fGasto");
    certo((await p.texto("#toast")).includes("Cadastre um cartão para editar esta compra"), "recusa: " + await p.texto("#toast"));
    igual(canon(await guardado(p)), canon(antes), "nada muda");
  },
  "2.2: entrada com data futura não entra no na conta de agora": async (p) => {
    await fixarHoje(p, "2027-03-06");
    await comPessoas(p, baseSaldo());
    await mexer(p, (s) => { s.meses["2027-03"].entradas.push({ id: "e9", valor: 300, descricao: "Pix", data: "2027-03-20", criado: 2 }); });
    await p.recarregar();
    const n = await naContaDe(p, "2027-03");
    igual(n.agora, 2000, "a entrada do dia 20 ainda não entrou");
    igual(n.depois + "|" + n.fim, "1800|1800", "mas entra no fim e no depois das contas");
    await fixarHoje(p, "2027-03-20");
    igual(await agoraDe(p, "2027-03"), 2300 - 500, "no dia 20 ela entra (a fatura do dia 10 já foi considerada paga)");
  },
  "2.2: lembrete não avisa conta já paga": async (p) => {
    await fixarHoje(p, "2027-03-03");
    await comPessoas(p, baseSaldo());
    const nomes = () => p.avaliar(() => window.__cx.aVencer(10).map((v) => v.nome).join(","));
    igual(await nomes(), "Aluguel,Fatura Nubank", "sem marca: as duas");
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "f:f1", { pago: "2027-03-02" }));
    igual(await nomes(), "Fatura Nubank", "o Aluguel pago sai do lembrete");
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: false }));
    igual(await nomes(), "Fatura Nubank", "ainda não paguei continua avisando");
    await p.avaliar(() => window.__cx.marcarConta("2027-03", "c:k1", { pago: "2027-03-03" }));
    igual(await nomes(), "", "a fatura paga também sai");
  },
  "2.2: encerrar assinatura vendo um mês passado não muda o passado": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 50, parcelas: 0, inicio: "2026-11", partes: undefined })] }, LAZER));
    await p.clicar('[data-act="cart-prev"]'); await p.clicar('[data-act="cart-prev"]');
    await verCompraT(p, "a1"); await p.clicar('#folhaCompra [data-act="ass-end"]');
    igual((await guardado(p)).compras[0].fim, "2027-02", "encerra a partir da fatura do mês atual, não da que se via");
  },
});
// 2.3: renda e fatias (campos novos, lidos com segurança)
Object.assign(TESTES, {
  "2.3: dados da 2.2 abrem sem gravar campo novo": async (p) => {
    const dados = Object.assign({ cartaoNoPlanoDesde: "2027-03", meses: { "2027-03": { gastos: [] }, "2027-04": { gastos: [], limites: { lazer: 400 } } } }, LAZER);
    await comPessoas(p, dados);
    const sem = (s) => ["renda", "rendaDesde", "fatias"].filter((c) => c in s).join(",") + Object.keys(s.meses).filter((k) => "renda" in s.meses[k] || "fatias" in s.meses[k]).join(",");
    igual(sem(await guardado(p)), "", "o que estava guardado não ganhou campo");
    await importarBackup(p, Object.assign({ onboarded: true, guiaVisto: true, cartoes: [] }, dados));
    const s = await guardado(p);
    igual(sem(s), "", "importar dados da 2.2 não cria renda, rendaDesde nem fatias");
    igual(Object.keys(s.meses).sort().join(","), "2027-03,2027-04", "os meses ficaram");
  },
  "2.3: backup com renda e fatias adulteradas é limpo": async (p) => {
    const lido = async (extra) => {
      await importarBackup(p, JSON.stringify(Object.assign({ onboarded: true, guiaVisto: true, ...LAZER }, extra)));
      return guardado(p);
    };
    igual("renda" in (await lido({ renda: -5 })), false, "renda negativa é descartada");
    igual("renda" in (await lido({ renda: "abc" })), false, "renda em texto não numérico é descartada");
    igual("renda" in (await lido({ renda: null })), false, "renda nula é descartada");
    igual((await lido({ renda: "3000" })).renda, 3000, "renda em texto numérico vira número");
    igual((await lido({ renda: 1234.5678 })).renda, 1234.57, "renda com até 2 casas");
    const a = await lido({ renda: 3000, rendaDesde: "2027-13" });
    igual(a.renda + "|" + ("rendaDesde" in a), "3000|false", "mês inválido some, a renda fica");
    igual(await p.avaliar(() => window.__cx.modoRenda("2027-03")), false, "sem mês, o modo não vale em mês nenhum");
    const b = await lido({ renda: 3000, rendaDesde: "2027-03" });
    igual(await p.avaliar(() => window.__cx.modoRenda("2027-02") + "|" + window.__cx.modoRenda("2027-03") + "|" + window.__cx.modoRenda("2027-04")), "false|true|true", "modoRenda vale do mês de início em diante");
    certo(b.rendaDesde === "2027-03", "rendaDesde válido fica");
    const fat = () => JSON.parse('{"lazer":150,"x":-1,"y":"20","__proto__":{"a":1},"z":"abc","w":0,"v":100,"u":12.3456}');
    const c = await lido({ renda: 3000, rendaDesde: "2027-03", fatias: fat(), meses: { "2027-03": { gastos: [], fatias: fat(), renda: null } } });
    igual(canon(c.fatias), canon({ v: 100, w: 0, y: 20, u: 12.35 }), "fatias: fora de 0-100 e lixo saem, texto numérico vira número, 2 casas");
    igual(await p.avaliar(() => ({}).a === undefined), true, "__proto__ do backup não mexe no protótipo dos objetos da página");
    igual("a" in c.fatias || Object.keys(c.fatias).includes("__proto__"), false, "__proto__ não entra nas fatias guardadas");
    igual(await p.avaliar(() => { const f = window.__cx.fatiasDoMes("2027-04"), m = window.__cx.fatiasDoMes("2027-03"); return "a" in f || "a" in m || Object.getPrototypeOf(f) !== Object.prototype || Object.getPrototypeOf(m) !== Object.prototype; }), false, "__proto__ não vira protótipo das fatias na página");
    igual(canon(c.meses["2027-03"].fatias), canon({ v: 100, w: 0, y: 20, u: 12.35 }), "fatias do mês limpas igual");
    igual("renda" in c.meses["2027-03"], false, "renda nula do mês é descartada");
    const d = await lido({ meses: { "2027-03": { gastos: [], renda: "2500", fatias: [1, 2] } } });
    igual(d.meses["2027-03"].renda, 2500, "renda do mês em texto numérico vira número");
    igual("fatias" in d.meses["2027-03"], false, "fatias que não é objeto é descartada");
    igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
  },
  "2.3: a 2.2 lê um backup da 2.3": async (p) => {
    const arq = join(RAIZ, "testes", "tmp-versao-2-2.html");
    const env = { ...process.env }; for (const v of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"]) delete env[v];
    const r = spawnSync("git", ["show", "f22aaee:index.html"], { cwd: RAIZ, env, maxBuffer: 64 * 1024 * 1024 });
    certo(r.status === 0, "git show f22aaee:index.html falhou (o commit da 2.2 precisa existir; no CI, checkout com fetch-depth: 0): " + String(r.stderr));
    certo(/const VERSION = '2\.2\.\d+'/.test(String(r.stdout)), "o arquivo extraído devia ser a 2.2");
    await writeFile(arq, r.stdout);
    try {
      await p.avaliar(() => { location.href = "/testes/tmp-versao-2-2.html"; }); await p.espera(700);
      certo(await p.ate(() => location.pathname.endsWith("tmp-versao-2-2.html") && document.readyState === "complete" && !!window.TemaCx), "a 2.2 não abriu");
      const novos = { renda: 3000, rendaDesde: "2027-03", fatias: { lazer: 40 } };
      const bkp = { onboarded: true, guiaVisto: true, ...LAZER, cartaoNoPlanoDesde: "2027-03", ...novos,
        meses: { "2027-03": { gastos: [], renda: 3500, fatias: { lazer: 25 } } } };
      await importarBackup(p, bkp);
      const s = await guardado(p);
      igual(canon({ renda: s.renda, rendaDesde: s.rendaDesde, fatias: s.fatias }), canon(novos), "a 2.2 guarda os campos novos");
      igual(s.meses["2027-03"].renda + "|" + canon(s.meses["2027-03"].fatias), '3500|{"lazer":25}', "a 2.2 guarda os campos novos do mês");
      igual(s.limitesPadrao.lazer, 500, "os limites do plano continuam");
      await p.aba("mes");
      certo((await p.avaliar(() => document.body.innerText)).includes("500"), "a 2.2 mostra o limite padrão (R$ 500)");
      await p.avaliar(() => { const o = URL.createObjectURL; window.__blobs = []; URL.createObjectURL = (b) => { window.__blobs.push(b); return o.call(URL, b); }; HTMLAnchorElement.prototype.click = function () {}; });
      await p.aba("ajustes/dados"); await p.avaliar(() => { const b = document.querySelector('[data-act="exp"]'); if (b) b.click(); }); await p.espera(300);
      const txt = await p.avaliar(async () => { const b = (window.__blobs || []).pop(); return b ? await b.text() : null; });
      certo(txt && txt.includes("caixinha"), "a 2.2 devia exportar o backup");
      const e = JSON.parse(txt);
      igual(canon({ renda: e.renda, rendaDesde: e.rendaDesde, fatias: e.fatias }), canon(novos), "exportar de volta mantém os campos novos");
      igual(e.meses["2027-03"].renda + "|" + canon(e.meses["2027-03"].fatias), '3500|{"lazer":25}', "exportar de volta mantém os campos novos do mês");
      igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
    } finally { await rm(arq, { force: true }); }
  },
});
// 2.3: a conta da renda (renda − contas fixas, o resto em fatias). Exemplo do desenho: renda 3000, Aluguel 1000 + Luz 500 em casa.
const CX23 = ["casa", "mercado", "lazer", "transporte", "guardar"].map((id) => ({ id, nome: id, cor: "#9C9BF5" }));
const FIXO23 = (extra = {}) => Object.assign({ id: "alu", desc: "Aluguel", valor: 1000, caixinha: "casa", forma: "Pix", dia: 5, desde: "2027-01", pulados: [] }, extra);
const RENDA23 = (extra = {}) => Object.assign({ caixinhas: CX23, limitesPadrao: { casa: 1500, mercado: 700, lazer: 200 },
  fixos: [FIXO23(), FIXO23({ id: "luz", desc: "Luz", valor: 500, dia: 8 })],
  renda: 3000, rendaDesde: "2027-03", fatias: { mercado: 40, lazer: 20, transporte: 20, guardar: 20 } }, extra);
const GASTO23 = (extra = {}) => Object.assign({ id: "g1", valor: 100, descricao: "Gasto", caixinha: "lazer", forma: "Pix", data: "2027-03-02" }, extra);
const plano23 = (p, k) => p.avaliar((k) => window.__cx.planoRenda(k), k);
const resumo23 = (p, k) => p.avaliar((k) => window.__cx.resumoMes(k), k);
const limites23 = (p, k) => p.avaliar((k) => window.__cx.limites(k), k);
const linha23 = (r) => [r.renda, r.fixos, r.paraDividir, r.falta, r.livre, r.contasSemCx].join("|");
const lims23 = (r, ids = ["casa", "mercado", "lazer", "transporte", "guardar"]) => ids.map((id) => r.por[id].limite).join(",");
Object.assign(TESTES, {
  "2.3: conta do exemplo": async (p) => {
    await fixarHoje(p, "2027-03-10"); await comPessoas(p, RENDA23());
    const r = await plano23(p, "2027-03");
    igual(linha23(r), "3000|1500|1500|0|0|0", "renda|fixos|paraDividir|falta|livre|contasSemCx");
    igual(lims23(r), "1500,600,300,300,300", "limites: casa só contas, o resto em fatias");
    igual(canon(await limites23(p, "2027-03")), canon({ casa: 1500, mercado: 600, lazer: 300, transporte: 300, guardar: 300 }), "limites(k) devolve o plano");
    const R = await resumo23(p, "2027-03");
    igual([R.limite, R.renda, R.livre, R.gasto, R.sobra].join("|"), "3000|3000|0|1500|1500", "resumo: limite = renda, gasto = os fixos lançados, sobra");
    igual(R.por.casa.limite + "|" + R.por.mercado.limite, "1500|600", "o resumo por caixinha lê os limites do plano");
  },
  "2.3: fatias abaixo de 100 deixam sem caixinha": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fatias: { mercado: 40, lazer: 10, transporte: 10, guardar: 10 }, meses: { "2027-03": { gastos: [GASTO23({ valor: 200 })] } } }));
    const r = await plano23(p, "2027-03");
    igual(r.livre, 450, "70% dividido: 450 ficam sem caixinha");
    igual(lims23(r), "1500,600,150,150,150", "limites");
    const R = await resumo23(p, "2027-03");
    igual([R.limite, R.livre, R.gasto, R.sobra].join("|"), "3000|450|1700|1300", "a sobra é a renda menos os gastos (o sem caixinha conta como sobra)");
  },
  "2.3: centavos vão para sem caixinha": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fixos: [], renda: 1000.01, fatias: { mercado: 33.34, lazer: 33.33, transporte: 33.33 } }));
    const r = await plano23(p, "2027-03");
    igual(lims23(r, ["mercado", "lazer", "transporte"]), "333.4,333.3,333.3", "cada fatia em centavos, para baixo");
    igual(r.livre, 0.01, "o centavo que sobra fica sem caixinha");
    const soma = Math.round(Object.values(r.por).reduce((a, x) => a + x.limite, 0) * 100 + r.livre * 100);
    igual(soma, 100001, "limites + sem caixinha = a renda, sem passar");
  },
  "2.3: fatias que passam de 100 num backup não passam da renda": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fatias: { mercado: 100, lazer: 60, fantasma: 50 } }));
    const r = await plano23(p, "2027-03");
    igual(lims23(r), "1500,1500,0,0,0", "a primeira leva tudo; a que passa fica com o que restou");
    igual(r.livre, 0, "sem caixinha nunca fica negativo");
    igual("fantasma" in r.por, false, "fatia de id que não é caixinha não entra na conta");
  },
  "2.3: fatia de id desconhecido é ignorada": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fatias: { mercado: 40, lazer: 20, fantasma: 30 } }));
    const r = await plano23(p, "2027-03");
    igual(lims23(r), "1500,600,300,0,0", "só as caixinhas que existem levam fatia");
    igual(r.livre, 600, "os 40% sem caixinha conhecida ficam sem caixinha");
    igual("fantasma" in (await limites23(p, "2027-03")), false, "limites(k) não ganha o id desconhecido");
  },
  "2.3: fixo corrigido no mês e fixo pulado": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ meses: { "2027-03": { gastos: [GASTO23({ id: "gl", valor: 430, descricao: "Luz", caixinha: "casa", fixoId: "luz" })] } } }));
    let r = await plano23(p, "2027-03");
    igual(r.fixos + "|" + r.por.casa.fixos + "|" + r.paraDividir, "1430|1430|1570", "a Luz entra pelo valor lançado no mês");
    await comPessoas(p, RENDA23({ fixos: [FIXO23(), FIXO23({ id: "luz", desc: "Luz", valor: 500, dia: 8, pulados: ["2027-03"] })] }));
    r = await plano23(p, "2027-03");
    igual(r.fixos + "|" + r.paraDividir, "1000|2000", "a Luz pulada no mês não entra");
    igual((await plano23(p, "2027-02")).fixos, 1500, "e continua valendo nos outros meses");
  },
  "2.3: gasto do fixo em outra caixinha": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ meses: { "2027-03": { gastos: [GASTO23({ id: "ga", valor: 1000, descricao: "Aluguel", caixinha: "mercado", fixoId: "alu" })] } } }));
    const r = await plano23(p, "2027-03");
    igual(r.por.mercado.fixos + "|" + r.por.casa.fixos + "|" + r.fixos, "1000|500|1500", "os 1000 do Aluguel vão para os fixos do mercado");
    igual(lims23(r), "500,1600,300,300,300", "limites");
  },
  "2.3: fixos maiores que a renda": async (p) => {
    await fixarHoje(p, "2027-03-10"); await comPessoas(p, RENDA23({ renda: 1000 }));
    const r = await plano23(p, "2027-03");
    igual(linha23(r), "1000|1500|0|500|0|0", "falta 500, nada para dividir");
    igual(lims23(r), "1500,0,0,0,0", "as fatias ficam com 0; a casa fica com as contas");
  },
  "2.3: meses antes do modo não mudam": async (p) => {
    await fixarHoje(p, "2027-03-10");
    // "sumiu": caixinha apagada com limite do mês guardado; antes do modo a linha dela continua com limite 0, como na 2.2
    const meses = { "2027-02": { gastos: [GASTO23({ valor: 80, data: "2027-02-03" }), GASTO23({ id: "g2", valor: 40, caixinha: "sumiu", data: "2027-02-04" })], limites: { lazer: 250, sumiu: 300 } } };
    await comPessoas(p, RENDA23({ meses }));
    const com = await resumo23(p, "2027-02");
    const sem = RENDA23({ meses }); delete sem.renda; delete sem.rendaDesde; delete sem.fatias;
    await comPessoas(p, sem);
    igual(canon(com), canon(await resumo23(p, "2027-02")), "fevereiro igual com e sem o modo");
    igual(com.renda + "|" + com.livre + "|" + com.limite + "|" + com.por.sumiu.limite, "null|0|2450|0", "sem o modo: renda null, livre 0, limites digitados, caixinha apagada com limite 0");
    igual(canon(await limites23(p, "2027-02")), canon({ casa: 1500, mercado: 700, lazer: 250, sumiu: 300 }), "limites(k) como antes");
  },
  "2.3: mês futuro usa renda padrão e valor do fixo": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ meses: { "2027-03": { gastos: [GASTO23({ id: "gl", valor: 430, descricao: "Luz", caixinha: "casa", fixoId: "luz" })], renda: 3500 } } }));
    igual((await plano23(p, "2027-03")).renda, 3500, "março tem renda só deste mês");
    const r = await plano23(p, "2027-05");
    igual(linha23(r), "3000|1500|1500|0|0|0", "maio: renda padrão e a Luz pelo valor do fixo (sem gasto lançado ainda)");
    igual(r.por.casa.fixos, 1500, "fixos da casa em maio");
  },
  "2.3: renda e fatias só deste mês": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ meses: { "2027-04": { gastos: [], renda: 2500, fatias: { lazer: 50 } } } }));
    const r = await plano23(p, "2027-04");
    igual(r.renda + "|" + r.livre, "2500|500", "abril usa a renda do mês e o mapa de fatias do mês inteiro");
    igual(lims23(r), "1500,0,500,0,0", "as fatias padrão não se misturam com as do mês");
  },
  "2.3: conta de caixinha apagada": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fixos: [FIXO23(), FIXO23({ id: "luz", desc: "Luz", valor: 500, dia: 8 }), FIXO23({ id: "net", desc: "Internet", valor: 100, caixinha: "sumiu", dia: 3 })] }));
    const r = await plano23(p, "2027-03");
    igual(linha23(r), "3000|1600|1400|0|0|100", "a conta sem caixinha sai da renda e aparece à parte");
    igual("sumiu" in r.por, false, "a conta sem caixinha não ganha fatia");
    igual((await limites23(p, "2027-03")).sumiu, 100, "limites(k) tem o valor da conta sem caixinha");
    const R = await resumo23(p, "2027-03");
    igual(R.por.sumiu.limite + "|" + R.por.sumiu.gasto + "|" + R.por.sumiu.sobra, "100|100|0", "a linha da caixinha apagada tem o limite da conta");
    igual((await limites23(p, "2027-05")).sumiu, 100, "no mês futuro também (pelo valor do fixo)");
    igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
  },
});
// 2.3: a tela de limites no modo da renda (ligar, fatias, escopo, desligar) e os outros caminhos que gravavam limites em reais
const CXL3 = [["a", "Mercado"], ["b", "Lazer"], ["c", "Guardar"]].map(([id, nome]) => ({ id, nome, cor: "#9C9BF5" }));
const TELA23 = (extra = {}) => Object.assign({ caixinhas: CXL3, limitesPadrao: { a: 500, b: 300, c: 200 } }, extra);
const RENDAT23 = (extra = {}) => TELA23(Object.assign({ renda: 3000, rendaDesde: "2027-03", fatias: { a: 50, b: 30, c: 20 } }, extra));
const abrirLimites = async (p) => { await p.aba("mes"); await p.avaliar(() => { document.querySelector("#dLim").open = true; }); };
const pctsNaTela = (p) => p.avaliar(() => [...document.querySelectorAll("#limInputs input[data-pct]")].map((i) => i.dataset.pct + "=" + i.value).join(","));
const rsNaTela = (p, id) => p.texto('#limInputs [data-rs="' + id + '"]');
const ligadoNaTela = (p) => p.avaliar(() => document.querySelector("#limRenda").checked);
Object.assign(TESTES, {
  "2.3: ligar sugere e só grava ao salvar": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23({ meses: { "2027-02": { gastos: [], entradas: [{ id: "e1", valor: 2500, descricao: "Salário", data: "2027-02-05" }] } } }));
    const antes = await guardado(p);
    igual(canon(await p.avaliar(() => window.__cx.sugestaoRenda())), canon({ renda: 2500, fatias: { a: 50, b: 30, c: 20 } }), "sugestão: entradas do mês passado e fatias pelos limites");
    await abrirLimites(p);
    igual(await ligadoNaTela(p), false, "o interruptor começa desligado");
    igual(await p.avaliar(() => !!document.querySelector("#limRendaV")), false, "sem o modo, a tela é a de hoje (sem campo da renda)");
    await p.clicar("#limRenda");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value), "2500", "a renda sugerida aparece para conferir");
    igual(await pctsNaTela(p), "a=50,b=30,c=20", "as fatias sugeridas aparecem");
    igual(await rsNaTela(p, "a"), "R$ 1.250,00", "o valor em reais ao lado da fatia");
    certo((await p.texto("#limInputs")).includes("Contas fixas"), "a linha das contas fixas aparece");
    certo((await p.texto("#limInputs")).includes("Sem caixinha"), "a linha sem caixinha aparece");
    igual(canon(await guardado(p)), canon(antes), "ligar não grava nada antes do Salvar");
    await enviar(p, "#fLim");
    const s = await guardado(p);
    igual(s.renda + "|" + s.rendaDesde + "|" + canon(s.fatias), '2500|2027-03|{"a":50,"b":30,"c":20}', "o Salvar liga o modo do mês atual em diante");
    igual(canon(s.limitesPadrao), canon(antes.limitesPadrao), "os limites digitados ficam como estavam");
    igual(await ligadoNaTela(p), true, "o interruptor fica ligado");
    // prints da tela no modo: 320 px, celular comum e PC
    await p.avaliar(() => document.querySelector("#dLim").scrollIntoView());
    await p.print("2.3-limites-renda-360");
    await p.tamanho(320, 700); await p.espera(150); await p.avaliar(() => document.querySelector("#dLim").scrollIntoView()); await p.print("2.3-limites-renda-320");
    await p.tamanho(1280, 900); await p.espera(150); await p.avaliar(() => document.querySelector("#dLim").scrollIntoView()); await p.print("2.3-limites-renda-pc");
    const larg = await p.avaliar(() => document.documentElement.scrollWidth <= window.innerWidth);
    igual(larg, true, "nada estoura a largura no PC");
    await p.tamanho(320, 700); await p.espera(150);
    igual(await p.avaliar(() => document.documentElement.scrollWidth <= window.innerWidth), true, "nada estoura a largura em 320 px");
  },
  "2.3: fatias sugeridas descontam os fixos": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23({ fixos: [{ id: "f1", desc: "Aluguel", valor: 400, caixinha: "a", forma: "Pix", dia: 5, desde: "2027-01", pulados: [] }] }));
    // sem entradas no mês passado: renda = soma dos limites; base: a 500−400=100, b 300, c 200 (Σ 600)
    igual(canon(await p.avaliar(() => window.__cx.sugestaoRenda())), canon({ renda: 1000, fatias: { a: 16.66, b: 50, c: 33.33 } }), "fatias pela base sem os fixos, para baixo em 2 casas");
    await comPessoas(p, TELA23({ limitesPadrao: { a: 0, b: 0, c: 0 } }));
    igual(canon(await p.avaliar(() => window.__cx.sugestaoRenda())), canon({ renda: 0, fatias: { a: 0, b: 0, c: 0 } }), "sem base, todas 0");
  },
  "2.3: renda e fatia com vírgula": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23());
    await abrirLimites(p); await p.clicar("#limRenda");
    await p.digitar("#limRendaV", "3.000,50"); await p.digitar('#limInputs [data-pct="a"]', "33,33");
    igual(await rsNaTela(p, "a"), "R$ 1.000,06", "o valor ao lado muda ao digitar (33,33% de 3.000,50, para baixo)");
    await enviar(p, "#fLim");
    const s = await guardado(p);
    igual(s.renda + "|" + s.fatias.a, "3000.5|33.33", "gravado como número");
  },
  "2.3: fatias acima de 100 não salvam": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23());
    await abrirLimites(p); await p.clicar("#limRenda");
    await p.digitar('#limInputs [data-pct="a"]', "60");
    igual(await p.avaliar(() => document.querySelector('#fLim button[type="submit"]').disabled), true, "o Salvar fica desabilitado");
    certo((await p.texto("#limInputs")).includes("Passou 10% de 100%"), "a tela diz quanto passou: " + await p.texto("#limInputs"));
    await enviar(p, "#fLim");
    igual("renda" in (await guardado(p)), false, "nem forçando o envio grava");
    await p.digitar('#limInputs [data-pct="a"]', "50");
    igual(await p.avaliar(() => document.querySelector('#fLim button[type="submit"]').disabled), false, "voltando a 100%, o Salvar volta");
    // no modo, "Só este mês" também recusa
    await comPessoas(p, RENDAT23()); await abrirLimites(p);
    await p.digitar('#limInputs [data-pct="c"]', "20,01"); await enviar(p, "#fLim");
    igual("2027-03" in (await guardado(p)).meses && "fatias" in (await guardado(p)).meses["2027-03"], false, "o mês também não grava fatias acima de 100");
  },
  "2.3: caixinha sem fatia aparece como nova": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23({ fatias: { a: 50, b: 30 } }));
    await abrirLimites(p);
    certo(await p.avaliar(() => /nova/i.test(document.querySelector('#limInputs [data-pct="c"]').closest(".n-lr-cx").textContent)), "Guardar, sem chave nas fatias, tem a marca nova");
    igual(await p.avaliar(() => /nova/i.test(document.querySelector('#limInputs [data-pct="a"]').closest(".n-lr-cx").textContent)), false, "as outras não");
  },
  "2.3: mudar o padrão não muda meses passados": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23({ rendaDesde: "2027-01", meses: { "2027-02": { gastos: [], fatias: { a: 60, b: 40 } } } }));
    const jan = await resumo23(p, "2027-01"), fev = await resumo23(p, "2027-02");
    await abrirLimites(p);
    await p.clicar("#limS2 + label"); await p.digitar("#limRendaV", "3500"); await enviar(p, "#fLim"); // "Padrão" recarrega os campos: marcar antes de digitar
    igual(canon(await resumo23(p, "2027-01")), canon(jan), "janeiro igual");
    igual(canon(await resumo23(p, "2027-02")), canon(fev), "fevereiro igual");
    igual((await resumo23(p, "2027-03")).renda, 3500, "março com a renda nova");
    igual((await resumo23(p, "2027-04")).renda, 3500, "abril também");
    const s = await guardado(p);
    igual(s.renda + "|" + s.meses["2027-01"].renda + "|" + s.meses["2027-02"].renda, "3500|3000|3000", "os meses passados guardam a renda de antes");
    igual("fatias" in s.meses["2027-01"], false, "as fatias não mudaram: nada a guardar");
    igual(canon(s.meses["2027-02"].fatias), canon({ a: 60, b: 40 }), "as fatias próprias de fevereiro ficam");
    igual("2027-03" in s.meses && "renda" in s.meses["2027-03"], false, "o mês atual segue o padrão");
    // mudar as fatias padrão guarda as fatias de antes nos meses passados sem fatias próprias
    await p.avaliar(() => window.__cx.salvarRendaPadrao({ fatias: { a: 40, b: 40, c: 20 } }));
    const s2 = await guardado(p);
    igual(canon(s2.meses["2027-01"].fatias) + "|" + canon(s2.meses["2027-02"].fatias), canon({ a: 50, b: 30, c: 20 }) + "|" + canon({ a: 60, b: 40 }), "janeiro guarda as fatias de antes; fevereiro fica com as dele");
    igual(canon(await resumo23(p, "2027-01")), canon(jan), "janeiro continua igual");
  },
  "2.3: só este mês num mês passado": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23({ rendaDesde: "2027-01", meses: { "2027-01": { gastos: [] }, "2027-02": { gastos: [] } } }));
    const antes = await guardado(p);
    await p.avaliar(() => window.__cx.salvarRendaMes("2027-01", { renda: 4000 }));
    const s = await guardado(p);
    igual(s.meses["2027-01"].renda, 4000, "janeiro tem renda própria");
    igual(canon(Object.assign({}, s, { meses: Object.assign({}, s.meses, { "2027-01": antes.meses["2027-01"] }) })), canon(antes), "nada além de janeiro mudou");
    // pela tela: em fevereiro, "Só este mês"
    await abrirLimites(p); await p.clicar('#v-mes [data-act="mes-prev"]'); await p.avaliar(() => { document.querySelector("#dLim").open = true; });
    await p.digitar("#limRendaV", "2800"); await p.clicar("#limS1 + label"); await enviar(p, "#fLim");
    const s2 = await guardado(p);
    igual(s2.meses["2027-02"].renda + "|" + s2.renda + "|" + s2.meses["2027-01"].renda + "|" + ("2027-03" in s2.meses && "renda" in s2.meses["2027-03"]), "2800|3000|4000|false", "só fevereiro mudou");
    igual("fatias" in s2.meses["2027-02"], false, "só a renda mudou: as fatias do mês não são gravadas");
    // voltar este mês ao padrão apaga a renda e as fatias do mês
    await p.clicar('#fLim [data-act="lim-reset"]');
    const s3 = await guardado(p);
    igual("renda" in s3.meses["2027-02"] || "fatias" in s3.meses["2027-02"], false, "fevereiro voltou ao padrão");
  },
  "2.3: desligar devolve os limites de antes": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23({ meses: { "2027-03": { gastos: [], limites: { b: 250 } } } }));
    const lp = canon((await guardado(p)).limitesPadrao), l3 = canon(await limites23(p, "2027-03")), l4 = canon(await limites23(p, "2027-04"));
    await abrirLimites(p); await p.clicar("#limRenda"); await enviar(p, "#fLim");
    igual(typeof (await guardado(p)).renda, "number", "ligado");
    certo(canon(await limites23(p, "2027-03")) !== l3, "com o modo, os limites saem da renda");
    await p.clicar("#limRenda");
    igual(await ligadoNaTela(p), true, "o primeiro toque só pede confirmação");
    const txt = await p.texto("#limRendaTxt");
    certo(/limites de antes/.test(txt) && /de novo/i.test(txt), "a confirmação diz que os meses voltam aos limites de antes: " + txt);
    igual(typeof (await guardado(p)).renda, "number", "ainda ligado");
    await p.clicar("#limRenda");
    const s = await guardado(p);
    igual("renda" in s || "rendaDesde" in s, false, "desligar apaga a renda e o mês de início");
    igual(canon(s.fatias), canon({ a: 50, b: 30, c: 20 }), "as fatias ficam guardadas para religar");
    igual(canon(await limites23(p, "2027-03")) + canon(await limites23(p, "2027-04")), l3 + l4, "limites(k) igual ao de antes de ligar");
    igual(canon(s.limitesPadrao), lp, "limitesPadrao nunca mudou");
    igual(canon(s.meses["2027-03"].limites), canon({ b: 250 }), "o ajuste do mês em reais ficou");
    igual(await p.avaliar(() => !!document.querySelector("#limRendaV")), false, "a tela volta a ser a dos limites");
  },
  "2.3: remanejar no modo mexe nas fatias do mês": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23());
    const antes = await guardado(p);
    await p.aba("mes");
    await escolher(p, "#remDe", "a"); await escolher(p, "#remPara", "b"); await p.digitar("#remValor", "300"); await enviar(p, "#fRem");
    const s = await guardado(p);
    igual(canon(s.meses["2027-03"].fatias), canon({ a: 40, b: 40, c: 20 }), "300 de 3000 para dividir = 10% de a para b, só neste mês");
    igual(canon(s.limitesPadrao) + "|" + canon(s.meses["2027-03"].limites), canon(antes.limitesPadrao) + "|undefined", "nenhum limite em reais gravado");
    igual(canon(s.fatias), canon(antes.fatias), "as fatias padrão não mudam");
    igual(lims23(await resumo23(p, "2027-03"), ["a", "b", "c"]), "1200,1200,600", "os limites do mês acompanham");
    await escolher(p, "#remDe", "c"); await escolher(p, "#remPara", "a"); await p.digitar("#remValor", "700"); await enviar(p, "#fRem");
    igual(canon((await guardado(p)).meses["2027-03"].fatias), canon({ a: 40, b: 40, c: 20 }), "c só tem 20% (600): recusa");
    // soma abaixo de 100: só a conferência do remanejar impede tirar de c mais do que ela tem
    await comPessoas(p, RENDAT23({ fatias: { a: 50, b: 30, c: 10 } }));
    await p.aba("mes"); await escolher(p, "#remDe", "c"); await escolher(p, "#remPara", "b"); await p.digitar("#remValor", "400"); await enviar(p, "#fRem");
    igual("2027-03" in (await guardado(p)).meses && "fatias" in (await guardado(p)).meses["2027-03"], false, "c só tem 10% (300): não passa 400");
    await comPessoas(p, RENDAT23({ renda: 0 }));
    await p.aba("mes"); await escolher(p, "#remDe", "a"); await escolher(p, "#remPara", "b"); await p.digitar("#remValor", "10"); await enviar(p, "#fRem");
    igual("2027-03" in (await guardado(p)).meses && "fatias" in (await guardado(p)).meses["2027-03"], false, "sem nada para dividir: recusa");
  },
  "2.3: ligar, remanejar e desligar devolve os limites": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23());
    const l3 = canon(await limites23(p, "2027-03")), lp = canon((await guardado(p)).limitesPadrao);
    await abrirLimites(p); await p.clicar("#limRenda"); await p.digitar("#limRendaV", "1000"); await enviar(p, "#fLim");
    await escolher(p, "#remDe", "a"); await escolher(p, "#remPara", "b"); await p.digitar("#remValor", "100"); await enviar(p, "#fRem");
    igual(canon((await guardado(p)).meses["2027-03"].fatias), canon({ a: 40, b: 40, c: 20 }), "remanejou nas fatias");
    await p.clicar("#limRenda"); await p.clicar("#limRenda");
    const s = await guardado(p);
    igual("renda" in s, false, "desligado");
    igual(canon(await limites23(p, "2027-03")), l3, "limites(k) igual ao de antes de ligar");
    igual(canon(s.limitesPadrao) + "|" + canon(s.meses["2027-03"] && s.meses["2027-03"].limites), lp + "|undefined", "nenhum limite em reais foi gravado");
  },
  "2.3: painel da caixinha no modo grava a porcentagem": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23());
    const antes = await guardado(p);
    await p.aba("mes"); await p.clicar('#mesBoxes .box[data-cx="a"] [data-act="cx-abrir"]');
    igual(await abertaCx(p), true, "a folha abriu");
    certo((await p.texto("#cLimRot")).includes("%"), "o rótulo diz que é porcentagem: " + await p.texto("#cLimRot"));
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "50", "o campo traz a fatia do mês");
    await p.digitar("#cLim", "45");
    certo((await p.texto("#cLimDica")).includes("R$ 1.350,00"), "a dica mostra o valor em reais: " + await p.texto("#cLimDica"));
    await enviar(p, "#fCaixa");
    let s = await guardado(p);
    igual(canon(s.meses["2027-03"].fatias), canon({ a: 45, b: 30, c: 20 }), "só este mês: o mapa inteiro do mês com a mudança");
    igual(canon(s.fatias), canon(antes.fatias), "o padrão não mudou");
    await p.clicar('#mesBoxes .box[data-cx="a"] [data-act="cx-abrir"]');
    await p.clicar("#cS2 + label");
    igual(await p.avaliar(() => document.querySelector("#cLim").value), "50", "Padrão traz a fatia padrão");
    await p.digitar("#cLim", "40"); await enviar(p, "#fCaixa");
    s = await guardado(p);
    igual(s.fatias.a + "|" + s.meses["2027-03"].fatias.a, "40|45", "o padrão muda; março mantém o ajuste dele");
    await p.clicar('#mesBoxes .box[data-cx="a"] [data-act="cx-abrir"]');
    await p.digitar("#cLim", "60"); await enviar(p, "#fCaixa");
    igual((await guardado(p)).meses["2027-03"].fatias.a, 45, "passando de 100% não grava");
    await p.clicar('[data-act="cx-padrao-mes"]');
    s = await guardado(p);
    igual("fatias" in s.meses["2027-03"], false, "voltar ao padrão apaga as fatias do mês");
    igual(canon(s.limitesPadrao) + "|" + canon(s.meses["2027-03"].limites), canon(antes.limitesPadrao) + "|undefined", "nenhum limite em reais gravado");
    igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
  },
  "2.3: voltar ao padrão no modo mantém os limites digitados": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23({ meses: { "2027-03": { gastos: [], limites: { b: 250 } } } }));
    const l3 = canon(await limites23(p, "2027-03"));
    await abrirLimites(p); await p.clicar("#limRenda"); await enviar(p, "#fLim");
    await p.digitar("#limRendaV", "1800"); await p.clicar("#limS1 + label"); await enviar(p, "#fLim");
    igual((await guardado(p)).meses["2027-03"].renda, 1800, "renda só deste mês gravada");
    await p.clicar('#fLim [data-act="lim-reset"]');
    const s = await guardado(p);
    igual("renda" in s.meses["2027-03"] || "fatias" in s.meses["2027-03"], false, "a renda e as fatias do mês saem");
    igual(canon(s.meses["2027-03"].limites), canon({ b: 250 }), "o limite digitado do mês fica");
    await p.clicar("#limRenda"); await p.clicar("#limRenda");
    igual("renda" in (await guardado(p)), false, "desligado");
    igual(canon(await limites23(p, "2027-03")), l3, "limites(k) igual ao de antes de ligar (o 250 continua)");
  },
  "2.3: religar não traz de volta o só este mês antigo": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, TELA23({ meses: { "2027-01": { gastos: [], renda: 1234 } } }));
    await p.avaliar(() => { const c = window.__cx; c.ligarRenda({ renda: 3000, fatias: { a: 20, b: 30, c: 50 } }); c.salvarRendaMes("2027-03", { renda: 4000, fatias: { a: 10 } }); c.salvarRendaMes("2027-05", { renda: 5000 }); c.desligarRenda(); });
    await p.recarregar();
    await abrirLimites(p); await p.clicar("#limRenda");
    igual(await pctsNaTela(p), "a=20,b=30,c=50", "religar mostra as fatias guardadas, não a sugestão");
    await p.digitar("#limRendaV", "2500"); await enviar(p, "#fLim");
    igual(await p.avaliar(() => window.__cx.rendaDoMes("2027-03") + "|" + window.__cx.rendaDoMes("2027-05")), "2500|2500", "o só este mês antigo não passa por cima da renda confirmada");
    igual(canon(await p.avaliar(() => window.__cx.fatiasDoMes("2027-03"))), canon({ a: 20, b: 30, c: 50 }), "as fatias guardadas voltam");
    const s = await guardado(p);
    igual(canon(s.fatias), canon({ a: 20, b: 30, c: 50 }), "S.fatias gravado com as guardadas");
    igual(["2027-03", "2027-05"].some((k) => s.meses[k] && ("renda" in s.meses[k] || "fatias" in s.meses[k])), false, "as sobras do mês atual em diante saem");
    igual(s.meses["2027-01"].renda, 1234, "mês antes do novo rendaDesde não é tocado");
  },
});
// 2.3 T4: as fatias acompanham as caixinhas novas e as apagadas
const GASTOT4 = (cx, k) => ({ id: "g" + cx + k, valor: 10, descricao: "x", caixinha: cx, forma: "Pix", data: k + "-02" });
const apagarC23 = async (p, somar) => {
  await p.aba("ajustes");
  await p.clicar('[data-act="cx-del"][data-i="2"]'); await p.clicar('[data-act="cx-del"][data-i="2"]');
  await escolher(p, "#cxmv", "a");
  if (!somar) await p.avaliar(() => { document.querySelector("#cxmvLim").checked = false; });
  await p.clicar('[data-act="cx-move-ok"]'); await p.clicar('[data-act="cx-save"]');
  await p.recarregar();
};
Object.assign(TESTES, {
  "2.3: caixinha nova entra com 0%": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23());
    await p.aba("ajustes"); await p.clicar('[data-act="cx-add"]'); await p.clicar('[data-act="cx-save"]');
    const s = await guardado(p);
    igual(s.caixinhas.length, 4, "a caixinha nova foi salva");
    igual(canon(s.fatias), canon({ a: 50, b: 30, c: 20 }), "nenhuma chave nova nas fatias");
    await abrirLimites(p);
    certo(await p.avaliar(() => [...document.querySelectorAll("#limInputs input[data-pct]")].some((i) => i.value === "0" || i.value === "")), "a nova mostra 0%");
  },
  "2.3: apagar caixinha soma a fatia no destino": async (p) => {
    for (const somar of [true, false]) {
      await fixarHoje(p, "2027-03-10");
      await comPessoas(p, RENDAT23({ meses: { "2027-03": { gastos: [GASTOT4("c", "2027-03")] }, "2027-02": { gastos: [], fatias: { a: 60, c: 40 } }, "2027-01": { gastos: [], fatias: { a: 100 } } } }));
      await apagarC23(p, somar);
      const s = await guardado(p);
      igual(s.caixinhas.map((c) => c.id).join(","), "a,b", "a caixinha saiu");
      igual(canon(s.fatias), canon(somar ? { a: 70, b: 30 } : { a: 50, b: 30 }), "fatias padrão, somar=" + somar);
      igual(canon(s.meses["2027-02"].fatias), canon(somar ? { a: 100 } : { a: 60 }), "fatias de fevereiro, somar=" + somar);
      igual(canon(s.meses["2027-01"].fatias), canon({ a: 100 }), "janeiro, sem a apagada, não muda");
    }
  },
});
// 2.3 T5: o Início a partir da renda e o aviso de entradas a mais no Mês
const FATIAS70 = { mercado: 40, lazer: 10, transporte: 10, guardar: 10 }; // 70%: 450 dos 1500 para dividir ficam sem caixinha
// 2.3: a fita da renda saiu do Início e fica no resumo do Mês (#mesPlano); o helper abre o Mês antes de ler
const planoMes = async (p) => { await p.aba("mes"); return p.texto("#mesPlano"); };
const corFita = async (p) => { await p.aba("mes"); return p.avaliar(() => [...document.querySelectorAll("#mesPlano .n-fita i")].map((i) => i.style.background)); };
const rendaMais = (p) => p.avaliar(() => { const e = document.querySelector("#mesRendaMais"); return e && !e.hidden ? [...e.children].map((x) => x.textContent.replace(/\s+/g, " ").trim()).join(" | ") : null; });
const ENT23 = (valor, id = "e1") => ({ id, valor, descricao: "Entrada", data: "2027-03-05" });
Object.assign(TESTES, {
  "2.3: Início mostra a renda como total": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fatias: FATIAS70 })); await p.aba("inicio");
    const R = await resumo23(p, "2027-03");
    igual(R.limite, 3000, "R.limite é a renda");
    certo((await p.texto("#inResumo")).includes("de R$ 3.000,00"), "o total do Início é a renda");
    igual(await p.avaliar(() => !!document.querySelector("#v-inicio #inPlano, #v-inicio #mesPlano")), false, "a fita da renda não fica no Início");
    igual(await planoMes(p), "Renda R$ 3.000,00 · contas fixas R$ 1.500,00 · sem caixinha R$ 450,00", "linha do plano");
    // fita: contas fixas (neutra), as fatias na ordem das caixinhas (casa não tem fatia), sem caixinha (apagada)
    igual((await corFita(p)).join(","), "var(--muted),rgb(156, 155, 245),rgb(156, 155, 245),rgb(156, 155, 245),rgb(156, 155, 245),var(--faint)", "pedaços da fita");
    await p.print("23-mes-plano-360", true);
    await p.aba("inicio");
    certo((await p.avaliar(() => document.querySelector("#arco").getAttribute("aria-label"))).includes("% da renda do mês gasto"), "o arco fala da renda");
    for (const [w, h, nome] of [[320, 700, "320"], [412, 900, "412"], [1280, 800, "pc"]]) { await p.tamanho(w, h); await p.espera(200); await p.print("23-inicio-renda-" + nome, true); }
    await p.tamanho(360, 780);
    // fixos maiores que a renda: o plano avisa quanto falta
    await comPessoas(p, RENDA23({ renda: 1000 })); await p.aba("inicio");
    igual(await planoMes(p), "Renda R$ 1.000,00 · contas fixas R$ 1.500,00 · faltam R$ 500,00 para as contas", "linha do plano quando falta");
    // mudar a renda refaz a linha do Mês e o total do Início (a renda, R.limite, está na chave do Início)
    await p.avaliar(() => { window.__cx.salvarRendaPadrao({ renda: 4000 }); });
    await p.aba("mes"); await p.aba("inicio");
    certo((await p.texto("#inResumo")).includes("de R$ 4.000,00"), "o Início refaz o total: " + await p.texto("#inResumo"));
    // o Mês se refaz quando é desenhado (o gancho de teste grava sem passar pelo render da tela): ida e volta de mês no Mês
    await p.aba("mes"); await p.clicar('#v-mes [data-act="mes-next"]'); await p.clicar('#v-mes [data-act="mes-prev"]');
    igual(await planoMes(p), "Renda R$ 4.000,00 · contas fixas R$ 1.500,00 · sem caixinha R$ 0,00", "linha depois de mudar a renda");
  },
  "2.3: sem caixinha conta como sobra no Início": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23({ fatias: FATIAS70, meses: { "2027-03": { gastos: [GASTO23({ valor: 200 })] } } })); await p.aba("inicio");
    // limites das caixinhas somam 2550 (1500 + 1050); a renda é 3000: os 450 sem caixinha contam como sobra
    igual(await p.texto("#inSobra"), "R$ 1.300,00", "sobram = renda − gastos (fixos 1500 + 200)");
    await p.aba("mes"); // 2.3: o "gasto R$ X de R$ Y" fica no resumo do Mês
    igual(await p.texto("#mesResumo .n-fatos b"), "R$ 1.700,00", "gasto");
  },
  "2.3: entrou a mais e dividir também": async (p) => {
    await fixarHoje(p, "2027-03-10");
    // sem o modo, nada de aviso mesmo com entradas acima de qualquer renda guardada
    const sem = RENDA23({ fatias: FATIAS70, meses: { "2027-03": { gastos: [], entradas: [ENT23(3000), ENT23(800, "e2")] } } }); delete sem.renda; delete sem.rendaDesde;
    await comPessoas(p, sem); await p.aba("mes");
    igual(await rendaMais(p), null, "sem o modo, sem aviso");
    // entradas iguais à renda: sem aviso
    await comPessoas(p, RENDA23({ meses: { "2027-03": { gastos: [], entradas: [ENT23(3000)] } } })); await p.aba("mes");
    igual(await rendaMais(p), null, "entradas iguais à renda, sem aviso");
    await comPessoas(p, RENDA23({ fatias: FATIAS70, meses: { "2027-03": { gastos: [], entradas: [ENT23(3000), ENT23(800, "e2")] } } })); await p.aba("mes");
    igual(await rendaMais(p), "Entrou R$ 800,00 a mais que a sua renda | Dividir também", "aviso com o botão");
    const antes = await guardado(p);
    igual("renda" in antes.meses["2027-03"], false, "antes do toque nada gravado");
    await p.print("23-mes-renda-mais-360", true);
    await p.clicar('[data-act="renda-dividir"]');
    const s = await guardado(p);
    igual(s.meses["2027-03"].renda, 3800, "a renda do mês é igual às entradas");
    igual("fatias" in s.meses["2027-03"], false, "as fatias do mês seguem o padrão");
    igual(s.renda, 3000, "a renda padrão não muda");
    igual(await rendaMais(p), null, "o aviso some");
    await p.aba("inicio");
    igual(await planoMes(p), "Renda R$ 3.800,00 · contas fixas R$ 1.500,00 · sem caixinha R$ 690,00", "o Início divide a renda nova");
    // voltar o mês ao padrão: o aviso volta e o Início também
    await p.aba("mes"); await p.clicar('#fLim [data-act="lim-reset"]');
    certo(await rendaMais(p), "o aviso volta depois de voltar ao padrão");
    await p.aba("inicio");
    igual(await planoMes(p), "Renda R$ 3.000,00 · contas fixas R$ 1.500,00 · sem caixinha R$ 450,00", "o Início volta à renda padrão");
    // mês antes do modo: sem aviso
    await comPessoas(p, RENDA23({ meses: { "2027-02": { gastos: [], entradas: [ENT23(9000)] } } })); await p.aba("mes"); await p.clicar('#v-mes [data-act="mes-prev"]');
    igual(await rendaMais(p), null, "mês antes do modo, sem aviso");
  },
  "2.3: Início da 2.2 igual sem o modo": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const base = RENDA23({ meses: { "2027-03": { gastos: [GASTO23()], entradas: [ENT23(5000)] } } }); delete base.renda; delete base.rendaDesde; delete base.fatias;
    // 2.3: a linha do plano fica no resumo do Mês (#mesPlano); o Início e o resumo do Mês são os mesmos com fatias guardadas e sem renda
    const ler = async () => { await p.aba("inicio"); const a = await p.avaliar(() => [document.querySelector("#inResumo").innerText, document.querySelector("#inCx").innerText, document.querySelector("#arco").getAttribute("aria-label")]);
      await p.aba("mes"); const b = await p.avaliar(() => [document.querySelector("#mesResumo").innerText, !!document.querySelector("#mesPlano")]); await p.aba("inicio"); return a.concat(b); };
    await comPessoas(p, base);
    const sem = await ler();
    await comPessoas(p, Object.assign({}, base, { fatias: FATIAS70 }));
    igual(canon(await ler()), canon(sem), "o Início é o mesmo com fatias guardadas e sem renda");
    igual(sem[4], false, "sem a linha do plano");
    certo(sem[2].includes("% do limite do mês gasto"), "o arco fala do limite");
    await p.aba("mes"); igual(await rendaMais(p), null, "sem aviso de entradas");
  },
  "2.3: caixinha só de contas sem marca de atenção": async (p) => {
    const marcas = () => p.avaliar(() => Object.fromEntries([...document.querySelectorAll("#mesBoxes .box")].map((b) => [b.dataset.cx, b.querySelector(".pill").textContent])));
    await fixarHoje(p, "2027-03-10");
    // casa: limite = fixos (1500), tudo lançado; lazer: fatia 150, gastou 130 (mais de 80%); mercado: fatia 600, gastou 100
    const meses = { "2027-03": { gastos: [GASTO23({ valor: 130 }), GASTO23({ id: "g2", caixinha: "mercado" })] } };
    await comPessoas(p, RENDA23({ fatias: FATIAS70, meses })); await p.aba("mes");
    let m = await marcas();
    igual([m.casa, m.lazer, m.mercado].join(","), "tranquilo,atenção,tranquilo", "no modo: a casa só de contas não leva atenção; o lazer leva");
    // casa: fixos de 1500 e uma fatia de 500,10 (limite 2000,10). Gastou 100 além dos fixos: 80% do limite, mas só 20% da fatia
    const casa = (v) => RENDA23({ fatias: { casa: 33.34 }, meses: { "2027-03": { gastos: [GASTO23({ caixinha: "casa", valor: v })] } } });
    await comPessoas(p, casa(100)); await p.aba("mes");
    igual((await marcas()).casa, "tranquilo", "no modo: a parte livre da casa usou 20% da fatia");
    await comPessoas(p, casa(420)); await p.aba("mes");
    igual((await marcas()).casa, "atenção", "no modo: a parte livre da casa passou de 80% da fatia");
    // gastou além de fixos + fatia: continua estourando
    await comPessoas(p, RENDA23({ fatias: FATIAS70, meses: { "2027-03": { gastos: [GASTO23({ caixinha: "casa", valor: 50 })] } } })); await p.aba("mes");
    igual((await marcas()).casa, "estourou", "no modo: passou de fixos + fatia");
    // sem o modo: igual à 2.2 (casa com limite 1500 e 1500 gastos fica em atenção)
    const sem = RENDA23({ meses }); delete sem.renda; delete sem.rendaDesde; delete sem.fatias;
    await comPessoas(p, sem); await p.aba("mes");
    m = await marcas();
    igual([m.casa, m.lazer, m.mercado, m.transporte].join(","), "atenção,tranquilo,tranquilo,sem limite", "sem o modo, como antes");
  },
  "2.3: Início sem cor de atenção na caixinha só de contas": async (p) => {
    const cores = () => p.avaliar(() => Object.fromEntries([...document.querySelectorAll("#inCx .n-bloco[data-cx]")].map((b) => [b.dataset.cx, b.querySelector(".v").style.color])));
    await fixarHoje(p, "2027-03-10");
    const meses = { "2027-03": { gastos: [GASTO23({ valor: 130 }), GASTO23({ id: "g2", caixinha: "mercado" })] } };
    await comPessoas(p, RENDA23({ fatias: FATIAS70, meses })); await p.aba("inicio");
    let c = await cores();
    igual([c.casa, c.lazer, c.mercado].join(","), ",var(--warn),", "no modo: a casa só de contas sem cor de atenção; o lazer com 87% da fatia, com");
    // fatia de 500,10 na casa e 100 além dos fixos: 80% do limite, mas 20% da fatia
    await comPessoas(p, RENDA23({ fatias: { casa: 33.34 }, meses: { "2027-03": { gastos: [GASTO23({ caixinha: "casa", valor: 100 })] } } })); await p.aba("inicio");
    igual((await cores()).casa, "", "no modo: a parte livre da casa usou só 20% da fatia");
    const sem = RENDA23({ meses }); delete sem.renda; delete sem.rendaDesde; delete sem.fatias;
    await comPessoas(p, sem); await p.aba("inicio");
    c = await cores();
    igual([c.casa, c.lazer, c.mercado].join(","), "var(--warn),,", "sem o modo, como antes");
  },
  "2.3: ajuda da sobra fala da renda no modo": async (p) => {
    const ajuda = async () => { await p.clicar('#mesResumo [data-act="qm"]'); return p.texto("#mesResumo .qmtxt"); };
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDA23()); await p.aba("mes");
    const com = await ajuda();
    certo(com.includes("renda") && !com.includes("soma dos limites"), "no modo a ajuda fala da renda: " + com);
    const sem = RENDA23(); delete sem.renda; delete sem.rendaDesde;
    await comPessoas(p, sem); await p.aba("mes");
    certo((await ajuda()).startsWith("Sobra do mês é a soma dos limites das caixinhas"), "sem o modo, a ajuda de antes");
  },
});
// 2.3 T6: a apresentação inicial pergunta a renda
const onbLimites = async (p, vals) => { for (let i = 0; i < vals.length; i++) await p.digitar('[data-onb="1"][data-i="' + i + '"][data-f="limite"]', vals[i]); };
Object.assign(TESTES, {
  "2.3: apresentação com renda liga o modo": async (p) => {
    await p.clicar('[data-act="onb-next"]');
    const n = await p.avaliar(() => document.querySelectorAll('[data-onb="1"][data-f="limite"]').length);
    await onbLimites(p, ["600", "300", "100", "0", "0", "0", "0", "0"].slice(0, n));
    certo(await p.avaliar(() => !!document.querySelector("#onbRenda")), "o campo da renda aparece");
    certo((await p.texto("#v-inicio .onb")).includes("Quanto você recebe por mês (opcional)"), "rótulo do campo");
    await p.digitar("#onbRenda", "3.000,50");
    await p.print("2.3-onb-renda-360");
    await p.tamanho(320, 700); await p.espera(150); await p.print("2.3-onb-renda-320");
    await p.tamanho(1280, 900); await p.espera(150); await p.print("2.3-onb-renda-pc");
    igual(await p.avaliar(() => document.documentElement.scrollWidth <= window.innerWidth), true, "nada estoura a largura no PC");
    await p.tamanho(320, 700); await p.espera(150);
    igual(await p.avaliar(() => document.documentElement.scrollWidth <= window.innerWidth), true, "nada estoura a largura em 320 px");
    await p.tamanho(360, 780);
    await p.clicar('[data-act="onb-next"]'); await p.clicar('[data-act="onb-fim"]');
    const s = await guardado(p);
    igual(s.renda, 3000.5, "renda com vírgula lida como 3000,5");
    certo(/^[0-9]{4}-[0-9]{2}$/.test(s.rendaDesde), "rendaDesde é o mês atual: " + s.rendaDesde);
    const lim = s.limitesPadrao, ids = s.caixinhas.map((c) => c.id), tot = ids.reduce((a, id) => a + lim[id], 0);
    igual(tot, 1000, "os limites digitados continuam em limitesPadrao");
    igual(canon(s.fatias), canon(await p.avaliar(() => window.__cx.sugestaoRenda().fatias)), "fatias pela regra da sugestão");
    igual(s.fatias[ids[0]], 60, "primeira fatia: 600 de 1000");
    igual(await p.avaliar(() => window.__cx.modoRenda(new Date().toISOString().slice(0, 7))), true, "o modo está ligado");
  },
  "2.3: apresentação sem renda fica como antes": async (p) => {
    for (const renda of [null, "", "0", "abc"]) {
      await p.avaliar(() => { localStorage.clear(); }); await p.recarregar();
      await p.clicar('[data-act="onb-next"]');
      await p.digitar('[data-onb="1"][data-i="0"][data-f="limite"]', "500");
      if (renda !== null) await p.digitar("#onbRenda", renda);
      await p.clicar('[data-act="onb-next"]'); await p.clicar('[data-act="onb-fim"]');
      const s = await guardado(p);
      igual(s.renda === undefined && s.rendaDesde === undefined && s.fatias === undefined, true, "sem renda nada novo é gravado (renda=" + renda + ")");
      igual(s.limitesPadrao[s.caixinhas[0].id], 500, "os limites são gravados como antes");
    }
    // reabrir a apresentação não mostra o campo e não liga nada
    await p.clicar('[data-act="onb-skip"]').catch(() => {});
    await p.avaliar(() => { window.location.hash = "#guia"; }); await p.espera(150);
    await p.clicar('#v-guia [data-act="onb-replay"]'); await p.clicar('[data-act="onb-next"]');
    igual(await p.avaliar(() => !!document.querySelector("#onbRenda")), false, "reabrir não mostra o campo");
    await p.clicar('[data-act="onb-next"]'); await p.clicar('[data-act="onb-fim"]');
    igual((await guardado(p)).renda, undefined, "reabrir não liga o modo");
  },
});
// 2.3: acertos da revisão final
Object.assign(TESTES, {
  "2.3: Padrão na tela de limites mostra e grava o padrão": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23({ meses: { "2027-03": { gastos: [], renda: 3800, fatias: { a: 60, b: 20, c: 20 } } } }));
    await abrirLimites(p);
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value) + "|" + await pctsNaTela(p), "3800|a=60,b=20,c=20", "só este mês: a renda e as fatias do mês");
    await p.clicar("#limS2 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value) + "|" + await pctsNaTela(p), "3000|a=50,b=30,c=20", "Padrão: a renda e as fatias padrão");
    await p.digitar('#limInputs [data-pct="a"]', "40"); await enviar(p, "#fLim");
    const s = await guardado(p);
    igual(s.renda + "|" + canon(s.fatias), "3000|" + canon({ a: 40, b: 30, c: 20 }), "o padrão muda só na fatia mexida; a renda própria do mês não vira padrão");
    igual(s.meses["2027-03"].renda + "|" + canon(s.meses["2027-03"].fatias), "3800|" + canon({ a: 60, b: 20, c: 20 }), "o mês continua com o ajuste dele");
    await p.clicar("#limS1 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value) + "|" + await pctsNaTela(p), "3800|a=60,b=20,c=20", "voltar a só este mês mostra o mês de novo");
  },
  "2.3: só este mês grava só o que mudou": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23());
    await abrirLimites(p); await p.digitar("#limRendaV", "3500"); await enviar(p, "#fLim");
    let m = (await guardado(p)).meses["2027-03"];
    igual(m.renda + "|" + ("fatias" in m), "3500|false", "só a renda mudou: grava a renda e não as fatias");
    await comPessoas(p, RENDAT23());
    await abrirLimites(p); await p.digitar('#limInputs [data-pct="a"]', "40"); await p.digitar('#limInputs [data-pct="b"]', "40"); await enviar(p, "#fLim");
    m = (await guardado(p)).meses["2027-03"];
    igual(("renda" in m) + "|" + canon(m.fatias), "false|" + canon({ a: 40, b: 40, c: 20 }), "só as fatias mudaram: grava o mapa inteiro e não a renda");
    await comPessoas(p, RENDAT23({ meses: { "2027-03": { gastos: [], renda: 3800 } } }));
    await abrirLimites(p); await p.digitar('#limInputs [data-pct="c"]', "10"); await enviar(p, "#fLim");
    m = (await guardado(p)).meses["2027-03"];
    igual(m.renda + "|" + canon(m.fatias), "3800|" + canon({ a: 50, b: 30, c: 10 }), "a renda própria que já existia continua");
    await comPessoas(p, RENDAT23());
    await abrirLimites(p); await enviar(p, "#fLim");
    m = (await guardado(p)).meses["2027-03"];
    igual(!!m && ("renda" in m || "fatias" in m), false, "nada mudou: nada é gravado");
  },
  "2.3: renda acima de 1 bilhão é recusada": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const lido = async (extra) => { await importarBackup(p, JSON.stringify(Object.assign({ onboarded: true, guiaVisto: true, ...LAZER }, extra))); return guardado(p); };
    igual("renda" in (await lido({ renda: 1e308, rendaDesde: "2027-03" })), false, "renda 1e308 do backup é descartada");
    igual("renda" in (await lido({ renda: 1e9 + 1 })), false, "acima de 1 bilhão é descartada");
    igual((await lido({ renda: 1e9 })).renda, 1e9, "1 bilhão ainda vale");
    const s = await lido({ renda: 3000, rendaDesde: "2027-03", meses: { "2027-03": { gastos: [], renda: 1e308 } } });
    igual("renda" in s.meses["2027-03"], false, "a renda do mês também tem teto");
    igual(await p.avaliar(() => window.__cx.salvarRendaMes("2027-03", { renda: 2e9 })), false, "gravar acima do teto é recusado");
    const inf = await p.avaliar(() => { const t = document.body.innerText, i = t.indexOf("Infinity"); return i < 0 ? "" : t.slice(Math.max(0, i - 80), i + 20); });
    igual(inf, "", "nada de Infinity na tela");
  },
  "2.3: contas sem caixinha na tela de limites": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23());
    await abrirLimites(p);
    igual(await p.avaliar(() => /Contas sem caixinha/.test(document.querySelector("#limInputs").innerText)), false, "sem conta órfã, sem a linha");
    await comPessoas(p, RENDAT23({ fixos: [{ id: "f1", desc: "Velho", valor: 200, caixinha: "sumiu", forma: "Pix", dia: 5, desde: "2027-01", pulados: [] }] }));
    await abrirLimites(p);
    const t = await p.avaliar(() => document.querySelector("#limInputs").innerText.replace(/\s+/g, " ")); // innerText: só o que aparece
    certo(/Contas sem caixinha\s*R\$ 200,00/.test(t), "a linha aparece com o valor: " + t);
    certo(/Contas fixas\s*R\$ 200,00/.test(t), "o valor continua dentro das contas fixas: " + t);
  },
  "2.3: apresentação com limites zerados divide em partes iguais": async (p) => {
    await p.clicar('[data-act="onb-next"]');
    const n = await p.avaliar(() => document.querySelectorAll('[data-onb="1"][data-f="limite"]').length);
    await onbLimites(p, Array(n).fill("0"));
    await p.digitar("#onbRenda", "3000");
    await p.clicar('[data-act="onb-next"]'); await p.clicar('[data-act="onb-fim"]');
    const s = await guardado(p), ids = s.caixinhas.map((c) => c.id), cada = Math.floor(10000 / ids.length) / 100;
    igual(ids.map((id) => s.fatias[id]).join(","), ids.map(() => cada).join(","), "cada caixinha com a mesma fatia, para baixo em centavos de %");
    certo(ids.reduce((a, id) => a + s.fatias[id], 0) <= 100, "a soma não passa de 100");
  },
});

/* ---------- 2.4 (etapa 1): Cartão em camadas ---------- */
// cada compra tem uma linha que abre a folha da compra (#folhaCompra) com os dados e os botões de antes
const DOIS_CARTOES = { cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }, { id: "k2", nome: "Inter", fecha: 1, vence: 10 }] };
const CARTAO24 = (extra = {}) => Object.assign({ cartaoNoPlanoDesde: "2027-03", pessoas: [{ nome: "Ana", cor: "#C9A6F5" }], compras: [
  COMPRA22(), COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 50, parcelas: 0, inicio: "2027-01", partes: undefined })] }, LAZER, extra);
const compraAbertaT = (p) => p.avaliar(() => { const e = document.querySelector("#folhaCompra"); return !!e && !e.hidden; });
const ui24 = (p, campo) => p.avaliar((c) => window.__cx.UI[c], campo);
Object.assign(TESTES, {
  "2.4: fatura com linhas que abrem a compra": async (p) => {
    await comExemplo(p); await p.aba("cartao");
    const linha = await p.avaliar(() => { const b = document.querySelector('#cartFaturas [data-act="ver-compra"]'); return b ? { id: b.dataset.id, val: b.querySelector(".val").textContent.trim() } : null; });
    certo(linha, "a fatura devia ter linhas que abrem a compra: " + await p.texto("#cartFaturas"));
    igual(await p.avaliar(() => document.querySelector('#cartFaturas [data-act="ver-compra"]').tagName), "BUTTON", "a linha é um botão");
    await p.clicar('#cartFaturas [data-act="ver-compra"]');
    certo(await p.visivel("#folhaCompra"), "a folha da compra abre");
    const c = (await guardado(p)).compras.find((x) => x.id === linha.id), f = await p.texto("#folhaCompra");
    certo(f.includes(c.desc) && f.includes(linha.val.replace(/\s+/g, " ")), "a folha mostra o nome e o valor: " + f);
    certo(await p.visivel('#folhaCompra [data-act="compra-edit"]') && await p.visivel('#folhaCompra [data-act="del-compra"]'), "a folha tem Editar e Apagar");
    certo((await p.texto('#folhaCompra [data-act="compra-edit"]')).includes("Editar") && (await p.texto('#folhaCompra [data-act="del-compra"]')).includes("Apagar"), "com os nomes de sempre");
    const soltos = await p.avaliar(() => [...document.querySelectorAll("#cartFaturas button.link, #cartParcelas button.link, #cartAssin button.link")].filter((b) => /Editar|Apagar|Encerrar|Reativar/.test(b.textContent)).length);
    igual(soltos, 0, "nenhum link de Editar, Apagar ou Encerrar solto nas listas");
    const linhas = await p.avaliar(() => ["#cartParcelas", "#cartAssin"].map((s) => document.querySelectorAll(s + ' [data-act="ver-compra"]').length));
    certo(linhas[0] + linhas[1] > 0, "Parcelas e Assinaturas também abrem a folha: " + linhas);
  },
  "2.4: ações da folha da compra fazem o mesmo de antes": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CARTAO24());
    // Editar: a folha de lançar abre com a compra carregada
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="c1"]');
    await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await compraAbertaT(p), false, "a folha da compra dá lugar à de lançar");
    certo(await p.visivel("#folhaGasto"), "a folha de lançar abre");
    igual(await ui24(p, "editC"), "c1", "com a compra em edição");
    igual(await p.avaliar(() => document.querySelector("#gDesc").value + "|" + document.querySelector("#gBtn").textContent.trim()), "Fone|Salvar compra", "a compra está no formulário");
    await fecharFolhaT(p); await p.espera(200);
    igual(await p.abaAtual(), "cartao", "fechar a edição continua no Cartão");
    // Encerrar uma assinatura grava o fim como antes (a partir da fatura do mês atual)
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="a1"]');
    await p.clicar('#folhaCompra [data-act="ass-end"]');
    igual((await guardado(p)).compras.find((c) => c.id === "a1").fim, "2027-02", "Encerrar grava o fim");
    certo(await compraAbertaT(p) && (await p.texto('#folhaCompra [data-act="ass-end"]')).includes("Reativar"), "a folha continua aberta e oferece Reativar");
    await p.clicar('#folhaCompra [data-act="ass-end"]');
    igual((await guardado(p)).compras.find((c) => c.id === "a1").fim, null, "Reativar tira o fim");
    await p.clicar('#folhaCompra [data-act="compra-fechar"]');
    // Apagar pede o segundo toque
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="c1"]');
    await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual((await guardado(p)).compras.length, 2, "o primeiro toque não apaga");
    certo((await p.texto('#folhaCompra [data-act="del-compra"]')).includes("Toque de novo"), "pede o segundo toque");
    await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual(JSON.stringify((await guardado(p)).compras.map((c) => c.id)), '["a1"]', "o segundo apaga");
    igual(await compraAbertaT(p), false, "e a folha fecha");
    certo(!(await p.texto("#cartFaturas")).includes("Fone"), "a compra sai da fatura");
  },
  "2.4: mais do cartão recolhido": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CARTAO24());
    const r = await p.avaliar(() => ["dParcelas", "dAssin", "dTerceiros", "dProx", "dPessoas", "dCartoes"].map((id) => { const d = document.getElementById(id); return d ? [id, d.tagName, d.open, !!d.closest("#cartMais")] : [id, null]; }));
    for (const [id, tag, aberto, dentro] of r.slice(0, 4)) { igual(tag, "DETAILS", id + " existe"); igual(aberto, false, id + " começa fechado"); igual(dentro, true, id + " fica em Mais do cartão"); }
    for (const [id, , , dentro] of r.slice(4)) igual(dentro, true, id + " fica em Mais do cartão");
    const sum = (id) => p.texto("#" + id + " > summary");
    certo(/Parcelas/.test(await sum("dParcelas")) && /1 em andamento/.test(await sum("dParcelas")) && /acabam em mai\/27/.test(await sum("dParcelas")), "Parcelas com a contagem: " + await sum("dParcelas"));
    certo(/Assinaturas/.test(await sum("dAssin")) && (await sum("dAssin")).includes("R$ 50,00 por mês"), "Assinaturas com o total: " + await sum("dAssin"));
    certo(/Quem te deve/.test(await sum("dTerceiros")) && (await sum("dTerceiros")).includes("falta receber R$ 40,00"), "Quem te deve com o falta receber: " + await sum("dTerceiros"));
    certo(/Próximas faturas/.test(await sum("dProx")) && /R\$/.test(await sum("dProx")), "Próximas faturas com a próxima: " + await sum("dProx"));
    igual(await p.avaliar(() => document.querySelector("#cartParcelas").checkVisibility()), false, "o conteúdo fica escondido até abrir");
    await p.clicar("#dParcelas > summary");
    certo(await p.visivel("#cartParcelas") && (await p.texto("#cartParcelas")).includes("Fone"), "abrir mostra as parcelas");
    // "Lançar compra no cartão" fica no fim
    igual(await p.avaliar(() => { const m = document.querySelector("#cartMais"), b = document.querySelector('[data-act="compra-nova"]'); return !!m && m.contains(b) && [...m.querySelectorAll("details")].every((d) => d.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); }), true, "o botão de lançar compra vem depois das seções");
    // sem cartão, Meus cartões abre sozinho
    await comPessoas(p, { cartoes: [] });
    igual(await p.avaliar(() => document.querySelector("#dCartoes").open), true, "sem cartão, Meus cartões abre");
  },
  "2.4: escolher o cartão": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign(CARTAO24({ compras: [COMPRA22({ partes: undefined }), COMPRA22({ id: "c9", cartao: "k2", desc: "Livro", valorParcela: 30, parcelas: 1, partes: undefined })] }), DOIS_CARTOES));
    certo(await p.visivel("#cartEsc"), "com 2 cartões a fileira aparece");
    igual(await p.avaliar(() => [...document.querySelectorAll('#cartEsc [data-act="cart-sel"]')].map((b) => b.textContent.trim() + ":" + b.getAttribute("aria-pressed")).join(",")), "Todos:true,Nubank:false,Inter:false", "Todos é o padrão");
    certo(await p.visivel('.n-fatura[data-cartao="k1"]') && await p.visivel('.n-fatura[data-cartao="k2"]'), "com Todos, um bloco por cartão");
    certo((await p.texto("#cartResumo")).includes("R$ 130,00"), "o topo soma todos: " + await p.texto("#cartResumo"));
    await p.clicar('#cartEsc [data-act="cart-sel"][data-id="k2"]');
    igual(await ui24(p, "cartSel"), "k2", "escolheu o Inter");
    certo(await p.visivel('.n-fatura[data-cartao="k2"]') && !(await p.visivel('.n-fatura[data-cartao="k1"]')), "só o bloco dele");
    const topo = await p.texto("#cartResumo");
    certo(topo.includes("R$ 30,00") && !topo.includes("R$ 130,00"), "o topo soma só ele: " + topo);
    igual(await p.avaliar(() => document.querySelector('#cartEsc [data-id="k2"]').getAttribute("aria-pressed")), "true", "o botão fica marcado");
    await p.clicar('[data-act="cart-next"]');
    igual(await ui24(p, "cartSel"), "k2", "trocar de mês mantém a escolha");
    certo(await p.visivel('.n-fatura[data-cartao="k2"]') && !(await p.visivel('.n-fatura[data-cartao="k1"]')) && (await p.texto('.n-fatura[data-cartao="k2"]')).includes("Nada nesta fatura"), "mês sem compras dele: " + await p.texto("#cartFaturas"));
    await p.clicar('[data-act="cart-prev"]');
    // apagar o cartão escolhido volta a Todos (e com 1 cartão a fileira some)
    await p.avaliar(() => { document.querySelector("#dCartoes").open = true; });
    await p.clicar('#cartList [data-act="del-cartao"][data-id="k2"]'); await p.clicar('#cartList [data-act="del-cartao"][data-id="k2"]');
    igual(await ui24(p, "cartSel"), "", "voltou a Todos");
    certo(!(await p.visivel("#cartEsc")), "com 1 cartão a fileira não aparece");
    certo((await p.texto("#cartResumo")).includes("R$ 100,00") && await p.visivel('.n-fatura[data-cartao="k1"]'), "o topo e o bloco do cartão que ficou: " + await p.texto("#cartResumo"));
  },
  "2.4: voltar fecha a folha da compra": { nativo: true, fn: async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CARTAO24());
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="c1"]');
    igual(await compraAbertaT(p), true, "a folha abriu");
    igual(await p.avaliar(() => window.__cx.voltarUmPasso()), true, "o voltar fez alguma coisa");
    await p.espera(300);
    igual(await compraAbertaT(p), false, "o voltar fecha a folha");
    igual(await p.abaAtual(), "cartao", "e continua no Cartão");
    igual(await p.avaliar(() => { const a = document.activeElement; return a && a.dataset.act + ":" + a.dataset.id; }), "ver-compra:c1", "o foco volta à linha");
    // pelo botão do aparelho e pelo Esc também
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="c1"]');
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(300);
    igual(await compraAbertaT(p), false, "o botão voltar do aparelho fecha a folha");
    igual(await p.abaAtual(), "cartao", "sem sair do Cartão");
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="a1"]');
    await tecla(p, "Escape"); await p.espera(300);
    igual(await compraAbertaT(p), false, "o Esc fecha a folha");
    igual(await p.abaAtual(), "cartao", "sem sair do Cartão");
  } },
  "2.4: voltar com a edição aberta pela folha da compra": { nativo: true, fn: async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CARTAO24());
    const passos = await p.avaliar(() => history.length);
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="c1"]');
    await p.clicar('#folhaCompra [data-act="compra-edit"]');
    certo(await p.visivel("#folhaGasto"), "a edição abriu");
    igual(await p.avaliar(() => history.length), passos + 1, "folha da compra e edição usam um passo só do histórico");
    igual(await p.avaliar(() => window.__cx.voltarUmPasso()), true, "o voltar fez alguma coisa");
    await p.espera(400);
    igual(await p.avaliar(() => document.querySelector("#folhaGasto").hidden), true, "o voltar fecha a edição");
    igual(await compraAbertaT(p), false, "sem reabrir a folha da compra");
    igual(await ui24(p, "editC"), null, "a compra sai da edição");
    igual(await p.abaAtual(), "cartao", "e continua no Cartão");
    igual(await p.avaliar(() => !!(history.state && history.state.folha)), false, "nenhum passo de folha sobrou no histórico");
    igual(await p.avaliar(() => { const a = document.activeElement; return a && a.dataset.act + ":" + a.dataset.id; }), "ver-compra:c1", "o foco volta à linha da compra");
    // o passo do histórico foi um só: o próximo voltar (o botão do aparelho) sai do Cartão
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(400);
    certo((await p.abaAtual()) !== "cartao", "o segundo voltar sai da aba: " + await p.abaAtual());
    igual(await compraAbertaT(p), false, "e nenhuma folha reabre");
  } },
  "2.4: apagar pela folha deixa o foco no bloco do cartão": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CARTAO24());
    await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="c1"]');
    await p.clicar('#folhaCompra [data-act="del-compra"]'); await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual(await compraAbertaT(p), false, "a folha fecha");
    igual(await p.avaliar(() => { const a = document.activeElement; return a && a !== document.body && a.matches('.n-fatura[data-cartao="k1"]'); }), true, "o foco fica no bloco do Nubank");
    // apagando pela lista de Assinaturas, o foco fica na lista
    await abrirT(p, "dAssin"); await p.clicar('#cartAssin [data-act="ver-compra"][data-id="a1"]');
    await p.clicar('#folhaCompra [data-act="del-compra"]'); await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "cartAssin", "o foco fica na lista de onde veio");
  },
  "2.4: Arrumar do Cartão é uma linha que abre": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const sem = COMPRA22({ partes: undefined }); delete sem.caixinha;
    await comPessoas(p, CARTAO24({ compras: [sem] }));
    certo(await p.visivel("#cartArrumar .n-arr-linha1"), "a linha compacta aparece");
    certo(/1 coisa para arrumar/.test(await p.texto("#cartArrumar .n-arr-linha1")), "com a contagem: " + await p.texto("#cartArrumar .n-arr-linha1"));
    certo(!(await p.visivel('#cartArrumar [data-act="cx-escolher"]')), "o conteúdo fica fechado");
    await p.clicar("#cartArrumar .n-arr-linha1");
    certo(await p.visivel('#cartArrumar [data-act="cx-escolher"]'), "tocar abre o conteúdo de hoje");
    igual(await p.avaliar(() => document.querySelector("#cartArrumar .n-arr-linha1").getAttribute("aria-expanded")), "true", "e diz que abriu");
    await p.clicar('#cartArrumar [data-act="cx-escolher"]');
    igual((await guardado(p)).compras[0].caixinha, "lazer", "a ação funciona como antes");
    certo(!(await p.visivel("#cartArrumar")), "sem pendência, some");
  },
  "2.4: prints do Cartão em camadas": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign(CARTAO24({ pessoas: [{ nome: "Ana Beatriz de Souza Lima", cor: "#C9A6F5" }], compras: [
      COMPRA22({ desc: "Presente com nome bem comprido para testar a quebra", parcelas: 10, partes: undefined }),
      COMPRA22({ id: "c2", desc: "Fone", valorParcela: 40, parcelas: 6, partes: undefined }),
      COMPRA22({ id: "c3", desc: "Jogo antigo", parcelas: 2, inicio: "2026-10", partes: undefined }),
      COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 44.9, parcelas: 0, inicio: "2027-01", partes: undefined }),
      COMPRA22({ id: "a2", desc: "Música dividida", valorParcela: 20, parcelas: 0, inicio: "2027-02", partes: [{ p: "", v: 10 }, { p: "Ana Beatriz de Souza Lima", v: 10 }] }),
      COMPRA22({ id: "c9", cartao: "k2", desc: "Livro", valorParcela: 30, parcelas: 1, partes: undefined })] }), DOIS_CARTOES));
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); }
      for (const [w, h] of [[320, 700], [412, 900], [1280, 800]]) {
        await p.tamanho(w, h); await p.aba("inicio"); await p.aba("cartao"); await p.espera(300);
        const r = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth,
          corta: [...document.querySelectorAll("#v-cartao *")].filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => [e.className || e.tagName, e.scrollWidth, e.clientWidth].join(":")),
          baixos: [...document.querySelectorAll('#cartEsc button, #cartFaturas [data-act="ver-compra"], #cartMais > details > summary')].filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim().slice(0, 20)) }));
        certo(r.sobra <= 0 && r.corta.length === 0, `o Cartão passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
        igual(r.baixos.join(","), "", `alvos de toque com menos de 44 px em ${w}px`);
        await p.print(`24-cartao-${tema}-${w}`, true);
        if (w !== 1280) continue;
        await p.avaliar(() => { ["dParcelas", "dAssin", "dTerceiros", "dProx"].forEach((id) => { document.getElementById(id).open = true; }); }); await p.espera(300);
        await p.print(`24-cartao-mais-${tema}-${w}`, true);
        await p.avaliar(() => { ["dParcelas", "dAssin", "dTerceiros", "dProx"].forEach((id) => { document.getElementById(id).open = false; }); });
      }
      await p.tamanho(320, 700); await p.espera(200);
      await p.clicar('#cartFaturas [data-act="ver-compra"][data-id="a2"]'); await p.espera(300);
      const f = await p.avaliar(() => { const c = document.querySelector("#folhaCompra .folha-caixa"); return { sobra: c.scrollWidth - c.clientWidth, corta: [...c.querySelectorAll("*")].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => e.className || e.tagName) }; });
      certo(f.sobra <= 0 && f.corta.length === 0, `a folha da compra passa da largura (${tema}): ` + JSON.stringify(f));
      await p.print(`24-cartao-folha-${tema}-320`);
      await p.clicar('#folhaCompra [data-act="compra-fechar"]');
    }
  },
});
// 2.4 (Task 2): conferir a fatura com o banco. Fatura de mar/27 do Nubank: Fone 160 + Streaming 44,90 = 204,90
const CONF24 = (extra = {}) => CARTAO24(Object.assign({ compras: [COMPRA22({ valorParcela: 160, partes: undefined }),
  COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 44.9, parcelas: 0, inicio: "2027-01", partes: undefined })] }, extra));
const caixaT = (ct, id) => `.n-fatura[data-cartao="${ct}"] input[type="checkbox"][data-conf="${id}"]`;
const resConfT = (p) => p.texto(".n-conf-res");
Object.assign(TESTES, {
  "2.4: conferir marca itens e mostra a diferença": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CONF24());
    igual(await p.avaliar(() => document.querySelectorAll('#cartFaturas input[type="checkbox"]').length), 0, "fora da conferência, nenhuma caixa de marcar");
    certo(await p.visivel('.n-fatura[data-cartao="k1"] [data-act="conferir"][data-id="k1"]'), "o bloco do cartão tem o botão Conferir com o banco");
    certo((await p.texto('.n-fatura[data-cartao="k1"] [data-act="conferir"]')).includes("Conferir com o banco"), "com o nome certo");
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    igual(await ui24(p, "conferindo"), "k1|2027-03", "o modo conferência liga para o cartão e o mês");
    certo(await p.visivel(caixaT("k1", "c1")) && await p.visivel(caixaT("k1", "a1")), "cada linha ganha uma caixa de marcar");
    certo(await p.visivel("#confBanco"), "o campo do valor no banco aparece");
    certo((await p.texto('label[for="confBanco"], .n-conf label')).includes("Valor no banco hoje"), "com o rótulo: " + await p.texto(".n-conf"));
    certo(await p.visivel('[data-act="conferir-fim"]'), "e o botão Terminar");
    certo((await resConfT(p)).includes("Conferido R$ 0,00 de R$ 204,90"), "começa sem nada conferido: " + await resConfT(p));
    await p.clicar(caixaT("k1", "c1"));
    igual(await compraAbertaT(p), false, "marcar a caixa não abre a folha da compra");
    certo((await resConfT(p)).includes("Conferido R$ 160,00 de R$ 204,90"), "um item: " + await resConfT(p));
    await p.clicar(caixaT("k1", "a1"));
    certo((await resConfT(p)).includes("Conferido R$ 204,90 de R$ 204,90"), "os dois: " + await resConfT(p));
    igual(JSON.stringify((await guardado(p)).conferencia["k1|2027-03"].itens), '["c1","a1"]', "as marcas ficam guardadas");
    await p.digitar("#confBanco", "204,90");
    certo(/bate/.test(await resConfT(p)), "valor do banco igual ao total: bate: " + await resConfT(p));
    await p.digitar("#confBanco", "200");
    certo((await resConfT(p)).includes("Diferença: −R$ 4,90"), "a diferença é banco − total: " + await resConfT(p));
    await p.digitar("#confBanco", "100 + 100");
    certo((await resConfT(p)).includes("Diferença: −R$ 4,90"), "aceita soma como o Saldo agora: " + await resConfT(p));
    const g = (await guardado(p)).conferencia["k1|2027-03"];
    igual(g.banco + "|" + g.em, "200|2027-03-10", "o valor do banco fica guardado com a data");
    // a linha, fora da caixa, continua abrindo a folha
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="ver-compra"][data-id="c1"]');
    igual(await compraAbertaT(p), true, "a linha abre a folha da compra");
    await p.clicar('#folhaCompra [data-act="compra-fechar"]');
    igual(await ui24(p, "conferindo"), "k1|2027-03", "fechar a folha continua na conferência");
    // recarregar mantém as marcas e o valor
    await p.recarregar(); await p.aba("cartao");
    certo((await p.texto('.n-fatura[data-cartao="k1"]')).includes("Conferido R$ 204,90 de R$ 204,90"), "o bloco lembra o que foi conferido: " + await p.texto('.n-fatura[data-cartao="k1"]'));
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    igual(await p.avaliar((a, b) => document.querySelector(a).checked && document.querySelector(b).checked, caixaT("k1", "c1"), caixaT("k1", "a1")), true, "as caixas voltam marcadas");
    igual(await p.avaliar(() => document.querySelector("#confBanco").value), "200,00", "o valor do banco volta");
    certo((await p.texto(".n-conf")).includes("anotado em 10/03"), "com a data: " + await p.texto(".n-conf"));
    // desmarcar e apagar o valor
    await p.clicar(caixaT("k1", "a1"));
    certo((await resConfT(p)).includes("Conferido R$ 160,00 de R$ 204,90"), "desmarcar tira da soma: " + await resConfT(p));
    await p.digitar("#confBanco", "");
    const h = (await guardado(p)).conferencia["k1|2027-03"];
    igual("banco" in h || "em" in h, false, "apagar o campo tira o valor e a data");
    igual(await p.avaliar(() => window.__cx.conferido("k1", "2027-03").marcados), 160, "conferido() soma o marcado");
    await p.clicar('[data-act="conferir-fim"]');
    igual(await ui24(p, "conferindo"), "", "Terminar sai do modo");
    igual(await p.avaliar(() => document.querySelectorAll('#cartFaturas input[type="checkbox"]').length), 0, "e as caixas somem");
    igual(await p.avaliar(() => { const a = document.activeElement; return a && a.dataset.act + ":" + a.dataset.id; }), "conferir:k1", "o foco volta ao botão Conferir");
    igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
  },
  "2.4: conferência não muda conta nenhuma": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CONF24({ meses: { "2027-03": { gastos: [{ id: "g1", valor: 30, data: "2027-03-02", caixinha: "lazer", descricao: "Pão", forma: "Pix" }], entradas: [{ id: "e1", valor: 2000, data: "2027-03-01", descricao: "Salário" }] } } }));
    const contas = () => p.avaliar(() => JSON.stringify([window.__cx.resumoMes("2027-03"), window.__cx.naConta("2027-03"), window.__cx.fatura("2027-03").total, window.__cx.contasDoMes("2027-03"), window.__cx.resumoMes("2027-04")]));
    // marcar e desmarcar grava o estado como o app o guarda (com os campos que ele completa ao ler), sem conferência
    await p.avaliar(() => { window.__cx.marcarConferido("k1", "2027-03", "c1", true); window.__cx.marcarConferido("k1", "2027-03", "c1", false); });
    igual("conferencia" in (await guardado(p)), false, "sem marca nenhuma, o campo não fica");
    const antes = await contas(), dados = JSON.stringify(Object.assign(await guardado(p), { conferencia: undefined }));
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    await p.clicar(caixaT("k1", "c1")); await p.digitar("#confBanco", "150");
    igual(await contas(), antes, "resumoMes, naConta, fatura e contasDoMes não mudam");
    igual(JSON.stringify(Object.assign(await guardado(p), { conferencia: undefined })), dados, "nenhum outro dado muda");
  },
  "2.4: compra que sai da fatura não conta": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign(CONF24(), DOIS_CARTOES));
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    await p.clicar(caixaT("k1", "c1")); await p.clicar(caixaT("k1", "a1"));
    certo((await resConfT(p)).includes("Conferido R$ 204,90 de R$ 204,90"), "os dois marcados: " + await resConfT(p));
    const trocar = async (ct) => {
      await p.clicar('.n-fatura[data-cartao="k1"] [data-act="ver-compra"][data-id="c1"], .n-fatura[data-cartao="k2"] [data-act="ver-compra"][data-id="c1"]');
      await p.clicar('#folhaCompra [data-act="compra-edit"]');
      await escolher(p, "#gCartao", ct); await enviar(p, "#fGasto"); await p.espera(200);
      igual((await guardado(p)).compras.find((c) => c.id === "c1").cartao, ct, "a compra mudou de cartão");
    };
    await trocar("k2");
    igual(await p.avaliar(() => JSON.stringify(window.__cx.conferido("k1", "2027-03"))), JSON.stringify({ marcados: 44.9, total: 44.9 }), "a compra que foi para o Inter não conta no Nubank");
    certo((await p.texto('.n-fatura[data-cartao="k1"]')).includes("Conferido R$ 44,90 de R$ 44,90"), "na tela também: " + await p.texto('.n-fatura[data-cartao="k1"]'));
    certo((await guardado(p)).conferencia["k1|2027-03"].itens.includes("c1"), "o id fica guardado");
    await trocar("k1");
    igual(await p.avaliar(() => window.__cx.conferido("k1", "2027-03").marcados), 204.9, "voltando ao cartão, conta de novo");
    // apagar a compra tira o id das conferências
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="ver-compra"][data-id="c1"]');
    await p.clicar('#folhaCompra [data-act="del-compra"]'); await p.clicar('#folhaCompra [data-act="del-compra"]');
    igual(JSON.stringify((await guardado(p)).conferencia["k1|2027-03"].itens), '["a1"]', "apagar a compra tira o id dela");
    // apagar o cartão apaga as conferências dele
    await p.clicar('[data-act="conferir-fim"]').catch(() => {});
    await p.avaliar(() => { document.querySelector("#dCartoes").open = true; });
    await p.clicar('#cartList [data-act="del-cartao"][data-id="k1"]'); await p.clicar('#cartList [data-act="del-cartao"][data-id="k1"]');
    const s = await guardado(p);
    igual(Object.keys(s.conferencia || {}).filter((k) => k.startsWith("k1|")).length, 0, "apagar o cartão apaga as conferências dele");
  },
  "2.4: backup com conferência adulterada": async (p) => {
    await importarBackup(p, JSON.stringify(Object.assign({ onboarded: true, guiaVisto: true, ...LAZER, cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }] },
      { conferencia: { "x": {}, "k1|2027-03": { itens: "a", banco: "9" }, "k1|2027-04": { itens: ["a", "a", 3], banco: -1 }, "k1|2027-05": { itens: ["b"], banco: 1e12, em: "ontem" }, "k1|2027-06": { itens: [], banco: 12.5, em: "2027-06-02" }, "k1|2027-13": { itens: ["z"] }, "k1|2027-07": { itens: ["w".repeat(101)] } } })));
    const s = await guardado(p);
    igual(canon(s.conferencia), canon({ "k1|2027-04": { itens: ["a"] }, "k1|2027-05": { itens: ["b"] }, "k1|2027-06": { itens: [], banco: 12.5, em: "2027-06-02" } }), "só sobra o que tem o formato certo");
    igual(await p.avaliar(() => JSON.stringify(window.__cx.conferenciaLimpa({ "k|2027-01": { itens: Array.from({ length: 600 }, (_, i) => "i" + i) } })["k|2027-01"].itens.length)), "500", "no máximo 500 itens");
    igual(await p.avaliar(() => window.__cx.conferenciaLimpa([1]) === undefined && window.__cx.conferenciaLimpa("x") === undefined), true, "o que não é objeto sai");
    // acabamento (Task 4): mês fora de 01..12, ids longos e muitas chaves
    const lim = await p.avaliar(() => { const L = window.__cx.conferenciaLimpa;
      const varias = {}; for (let i = 0; i < 2100; i++) varias["k" + i + "|2027-01"] = { itens: ["a"] };
      return { mes: Object.keys(L({ "k1|2027-13": { itens: ["a"] }, "k1|2027-00": { itens: ["a"] }, "k1|2027-12": { itens: ["a"] } })).join(","),
        ids: L({ "k|2027-01": { itens: ["x".repeat(101), "y".repeat(100)] } })["k|2027-01"].itens.map((x) => x.length).join(","),
        chaveLonga: Object.keys(L({ ["c".repeat(101) + "|2027-01"]: { itens: ["a"] } })).length,
        chaves: Object.keys(L(varias)).length }; });
    igual(lim.mes, "k1|2027-12", "mês fora de 01..12 sai");
    igual(lim.ids, "100", "id com mais de 100 caracteres sai");
    igual(lim.chaveLonga, 0, "cartão com id de mais de 100 caracteres sai");
    igual(lim.chaves, 2000, "no máximo 2000 chaves");
    await p.aba("cartao");
    igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
  },
  "2.4: voltar sai da conferência": { nativo: true, fn: async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CONF24());
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="ver-compra"][data-id="c1"]');
    igual(await compraAbertaT(p), true, "a folha abriu dentro da conferência");
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(300);
    igual(await compraAbertaT(p), false, "o primeiro voltar fecha a folha");
    igual(await ui24(p, "conferindo"), "k1|2027-03", "e fica na conferência");
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(300);
    igual(await ui24(p, "conferindo"), "", "o segundo voltar sai da conferência");
    igual(await p.abaAtual(), "cartao", "e continua no Cartão");
    igual(await p.avaliar(() => document.querySelectorAll('#cartFaturas input[type="checkbox"]').length), 0, "sem caixas de marcar");
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(400);
    certo((await p.abaAtual()) !== "cartao", "o terceiro voltar sai da aba: " + await p.abaAtual());
    // a conferência não fica pendurada ao trocar de mês
    await p.aba("cartao");
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    await p.clicar('[data-act="cart-next"]');
    igual(await ui24(p, "conferindo"), "", "trocar de mês sai da conferência");
  } },
  "2.4: conferência com valor grande cabe": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, CONF24({ compras: [COMPRA22({ desc: "Carro usado com nome comprido de verdade", valorParcela: 100000, partes: undefined }), COMPRA22({ id: "a1", desc: "Streaming", valorParcela: 44.9, parcelas: 0, inicio: "2027-01", partes: undefined })] }));
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); }
      for (const [w, h] of [[320, 700], [412, 900], [1280, 800]]) {
        await p.tamanho(w, h); await p.aba("inicio"); await p.aba("cartao"); await p.espera(200);
        if (!(await ui24(p, "conferindo"))) { await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]'); await marcar(p, caixaT("k1", "c1")); await p.digitar("#confBanco", "100000 + 40"); }
        await p.espera(200);
        const r = await p.avaliar(() => { const v = document.querySelector("#v-cartao"); return { sobra: document.documentElement.scrollWidth - innerWidth, vSobra: v.scrollWidth - v.clientWidth,
          corta: [...document.querySelectorAll("#v-cartao *")].filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible").map((e) => [e.className || e.tagName, e.scrollWidth, e.clientWidth].join(":")),
          baixos: [...document.querySelectorAll('#cartFaturas .n-conf-caixa, #cartFaturas [data-act="ver-compra"], #cartFaturas [data-act="conferir-fim"], #confBanco')].filter((b) => b.getBoundingClientRect().height < 44 || b.getBoundingClientRect().width < 44).map((b) => b.className || b.id) }; });
        certo(r.sobra <= 0 && r.vSobra <= 0 && r.corta.length === 0, `a conferência passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
        igual(r.baixos.join(","), "", `alvos de toque com menos de 44 px em ${w}px`);
        await p.print(`24-conferir-${tema}-${w}`, true);
      }
    }
  },
});
// 2.4 (Task 3): o Mês com a chave Resumo | Lançamentos | Gráficos
const mesAbaT = async (p, aba) => { await p.clicar(`#mesChave [data-aba="${aba}"]`); await p.espera(150); };
const chaveT = (p) => p.avaliar(() => [...document.querySelectorAll("#mesChave [data-aba]")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.aba).join(","));
const barraT = (p) => p.avaliar(() => { const a = document.querySelector('.tabs a[aria-current="page"]'); return a ? a.dataset.tab : ""; });
const idsRepetidosT = (p) => p.avaliar(() => { const v = {}; document.querySelectorAll("[id]").forEach((e) => { v[e.id] = (v[e.id] || 0) + 1; }); return Object.keys(v).filter((k) => v[k] > 1).join(","); });
Object.assign(TESTES, {
  "2.4: chave do Mês": async (p) => {
    await comExemplo(p); await p.aba("mes");
    igual(await chaveT(p), "resumo", "o Mês abre no Resumo");
    certo(await p.visivel("#mesResumo .n-resumo"), "o resumo à vista no Resumo");
    certo(await p.visivel("#mesContas"), "as contas do mês à vista no Resumo");
    igual(await p.visivel("#mesLista"), false, "a lista fica em Lançamentos");
    igual(await p.visivel("#gDias"), false, "os gráficos ficam em Gráficos");
    const alvos = await p.avaliar(() => [...document.querySelectorAll("#mesChave button")].map((b) => Math.round(b.getBoundingClientRect().height)));
    igual(alvos.length, 3, "três posições na chave");
    certo(alvos.every((h) => h >= 44), "a chave com alvos de 44 px: " + alvos);
    await mesAbaT(p, "lanc");
    igual(await chaveT(p), "lanc", "Lançamentos marcado na chave");
    certo(await p.visivel("#mesLista"), "Lançamentos mostra a lista");
    certo(await p.visivel("#fBusca"), "Lançamentos mostra a busca");
    igual(await p.visivel("#mesResumo .n-resumo"), false, "o resumo some em Lançamentos");
    await mesAbaT(p, "graf");
    igual(await chaveT(p), "graf", "Gráficos marcado na chave");
    certo(await p.visivel("#gDias svg"), "Gráficos mostra o calendário dos dias");
    certo(await p.visivel("#gRitmo svg"), "Gráficos mostra o ritmo");
    igual(await p.visivel("#mesLista"), false, "a lista some em Gráficos");
    igual(await barraT(p), "mes", "a barra continua no Mês");
    // a seta de mês do Mês troca o mês dos Gráficos
    const antes = await p.avaliar(() => document.querySelector("#gSeis").textContent + document.querySelector("#gRitmo").innerHTML);
    await p.clicar('#v-mes [data-act="mes-prev"]');
    certo((await p.avaliar(() => document.querySelector("#gSeis").textContent + document.querySelector("#gRitmo").innerHTML)) !== antes, "os Gráficos seguem o mês do Mês");
    igual(await chaveT(p), "graf", "trocar de mês fica nos Gráficos");
    await p.clicar('#v-mes [data-act="mes-hoje"]');
    // abrir o Mês pela barra volta ao Resumo (também estando no Mês)
    await p.clicar('.tabs a[data-tab="cartao"]'); await p.clicar('.tabs a[data-tab="mes"]'); await p.espera(150);
    igual(await chaveT(p), "resumo", "abrir o Mês pela barra volta ao Resumo");
    certo(await p.visivel("#mesResumo .n-resumo"), "o Resumo à vista depois da barra");
    await mesAbaT(p, "lanc"); await p.clicar('.tabs a[data-tab="mes"]'); await p.espera(150);
    igual(await chaveT(p), "resumo", "tocar no Mês da barra estando no Mês volta ao Resumo");
    // a escolha é da tela: nada é gravado
    certo(!JSON.stringify(await guardado(p)).includes("mesAba"), "a chave não vai para os dados");
    // "/" abre Lançamentos com o foco na busca
    await mesAbaT(p, "graf"); await p.avaliar(() => document.activeElement && document.activeElement.blur());
    await tecla(p, "/"); await p.espera(150);
    igual(await chaveT(p), "lanc", "/ abre Lançamentos");
    certo(await p.visivel("#fBusca"), "a busca à vista");
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "fBusca", "/ põe o foco na busca");
  },
  "2.4: #graficos abre o Mês nos Gráficos": async (p) => {
    await comExemplo(p);
    const confere = async (como) => {
      igual(await p.avaliar(() => !document.getElementById("v-mes").hidden), true, como + ": o Mês à vista");
      igual(await barraT(p), "mes", como + ": a aba Mês acesa na barra");
      igual(await chaveT(p), "graf", como + ": Gráficos marcado na chave");
      certo(await p.visivel("#mesPGraf"), como + ": os Gráficos à vista");
      certo(await p.visivel("#gRitmo svg"), como + ": o ritmo desenhado");
    };
    await p.avaliar(() => { location.hash = "#graficos"; }); await p.espera(250);
    await confere("endereço #graficos");
    igual(await p.avaliar(() => document.querySelectorAll("section.view#v-graficos, #v-graficos").length), 0, "a tela Gráficos própria saiu");
    igual(await idsRepetidosT(p), "", "ids repetidos na página");
    await p.aba("mes");
    igual(await chaveT(p), "resumo", "voltar ao endereço #mes mostra o Resumo");
    await p.aba("inicio"); await p.avaliar(() => document.activeElement && document.activeElement.blur());
    await tecla(p, "3"); await p.espera(250);
    await confere("atalho 3");
    await p.aba("inicio"); await p.clicar('#inLinks [data-go="graficos"]'); await p.espera(150);
    await confere("link Gráficos do Início");
    // a entrada da barra lateral do PC acende em Gráficos e no Mês conforme a chave
    const lado = () => p.avaliar(() => { const a = document.querySelector('#lado a[aria-current="page"]'); return a ? a.dataset.tab : ""; });
    igual(await lado(), "graficos", "Gráficos aceso na barra lateral");
    await mesAbaT(p, "resumo");
    igual(await lado(), "mes", "Mês aceso na barra lateral no Resumo");
  },
  "2.4: dia do calendário abre os lançamentos do dia": async (p) => {
    await comExemplo(p); await p.aba("graficos");
    await p.avaliar(() => document.querySelector('#gDias .g-pt[data-dia="4"]').dispatchEvent(new MouseEvent("click", { bubbles: true }))); await p.espera(200);
    igual(await chaveT(p), "lanc", "o dia abre Lançamentos");
    certo(await p.visivel("#mesPLanc"), "Lançamentos à vista");
    certo(await p.visivel("#fDia"), "com o filtro do dia");
    const lista = await p.texto("#mesLista");
    certo(lista.includes("Show com amigos") && !lista.includes("Uber"), "só os gastos do dia 4: " + lista);
    igual(await barraT(p), "mes", "a barra no Mês");
  },
  "2.4: filtros recolhidos": async (p) => {
    await comExemplo(p); await p.aba("mes"); await mesAbaT(p, "lanc");
    certo(await p.visivel("#fBusca"), "a busca sempre à vista");
    certo(await p.visivel("#fFiltros"), "o botão Filtros à vista");
    igual(await p.visivel("#fCx"), false, "Caixinha recolhida");
    igual(await p.visivel("#fForma"), false, "Forma recolhida");
    igual(await p.visivel("#fTodos"), false, "todos os meses recolhido");
    igual(await p.texto("#fFiltros"), "Filtros", "sem filtro, só Filtros");
    igual(await p.avaliar(() => document.querySelector("#fFiltros").getAttribute("aria-expanded")), "false", "fechado");
    certo((await p.avaliar(() => document.querySelector("#fFiltros").getBoundingClientRect().height)) >= 44, "o botão com 44 px");
    await p.clicar("#fFiltros");
    igual(await p.avaliar(() => document.querySelector("#fFiltros").getAttribute("aria-expanded")), "true", "aberto");
    certo(await p.visivel("#fCx") && await p.visivel("#fForma"), "Caixinha e Forma aparecem");
    await p.avaliar(() => { const s = document.querySelector("#fForma"); s.value = "Pix"; s.dispatchEvent(new Event("change", { bubbles: true })); });
    igual(await p.texto("#fFiltros"), "Filtros (1)", "um filtro ativo");
    const lista = await p.texto("#mesLista");
    certo(!lista.includes("Uber") || lista.includes("Pix"), "a lista filtra pela forma: " + lista);
    await p.clicar("#fFiltros");
    igual(await p.visivel("#fForma"), false, "fechar recolhe de novo");
    igual(await p.texto("#fFiltros"), "Filtros (1)", "fechado, o número continua");
    await p.avaliar(() => { const c = document.querySelector("#fTodos"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); });
    igual(await p.texto("#fFiltros"), "Filtros (2)", "dois filtros ativos");
    await p.clicar('[data-act="filtro-limpar"]');
    igual(await p.texto("#fFiltros"), "Filtros", "limpar zera o número");
  },
  "2.4: caminhos às contas abrem o Resumo": async (p) => {
    await comExemplo(p); await p.aba("mes"); await mesAbaT(p, "lanc");
    await p.aba("inicio");
    certo(await p.visivel("#inProx"), "a linha das próximas contas no Início");
    await p.clicar("#inProx"); await p.espera(300);
    igual(await p.abaAtual(), "mes", "o toque abre o Mês");
    igual(await chaveT(p), "resumo", "no Resumo");
    certo(await p.visivel("#mesContas"), "com as contas do mês à vista");
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "mesContas", "o foco nas contas do mês");
    // o "Ajustar limites" do Arrumar e os links do Início abrem as ferramentas do Resumo
    await mesAbaT(p, "graf"); await p.aba("inicio");
    await p.clicar('#inLinks [data-open="dFixos"]'); await p.espera(300);
    igual(await chaveT(p), "resumo", "Gastos fixos do Início abre o Resumo");
    certo(await p.visivel("#xValor"), "com os gastos fixos abertos");
  },
  "2.4: prints do Mês em três posições": async (p) => {
    await comExemplo(p);
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); }
      for (const [w, h] of [[320, 700], [412, 900], [1280, 800]]) {
        await p.tamanho(w, h); await p.aba("inicio"); await p.aba("mes"); await p.espera(200);
        for (const aba of ["resumo", "lanc", "graf"]) {
          await mesAbaT(p, aba); await p.espera(200);
          if (aba === "lanc") { await p.clicar("#fFiltros"); await p.espera(100); }
          const r = await p.avaliar(() => ({ sobra: document.documentElement.scrollWidth - innerWidth,
            // fora da tela, ou texto (folha sem filhos) que passa da própria caixa; a lista e o "?" têm sobras de desenho de propósito
            corta: [...document.querySelectorAll("#v-mes *")].filter((e) => { if (!e.checkVisibility() || e.closest(".n-graf, .qm")) return false; const r = e.getBoundingClientRect();
              return r.right > innerWidth + 0.5 || r.left < -0.5 || (!e.children.length && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "visible" && getComputedStyle(e).display !== "inline"); }).map((e) => [e.className || e.tagName, e.scrollWidth, e.clientWidth].join(":")),
            baixos: [...document.querySelectorAll("#mesChave button, #fFiltros, #exBanner .ghost")].filter((b) => b.checkVisibility() && b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim().slice(0, 20)),
            chave: [...document.querySelectorAll("#mesChave button")].map((b) => Math.round(b.getBoundingClientRect().top)) }));
          certo(r.sobra <= 0 && r.corta.length === 0, `o Mês (${aba}) passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
          igual(r.baixos.join(","), "", `alvos de toque com menos de 44 px em ${w}px (${aba})`);
          igual(new Set(r.chave).size, 1, `a chave numa linha só em ${w}px: ` + r.chave);
          await p.print(`24-mes-${aba}-${tema}-${w}`, true);
          if (aba === "lanc") await p.clicar("#fFiltros");
        }
      }
    }
  },
  "2.4: voltar não passa pela chave do Mês": { nativo: true, fn: async (p) => {
    await comExemplo(p); await p.aba("inicio");
    await p.clicar('.tabs a[data-tab="mes"]'); await mesAbaT(p, "lanc"); await mesAbaT(p, "graf");
    await p.avaliar(() => window.__nativo.voltar()); await p.espera(400);
    igual(await p.abaAtual(), "inicio", "o voltar sai do Mês direto (a chave não é um passo)");
  } },
});
// 2.4 (Task 4): Início, Metas e acabamento
const metaAbertaT = (p) => p.avaliar(() => { const e = document.querySelector("#folhaMeta"); return !!e && !e.hidden; });
const idMetaT = (p, nome) => p.avaliar((n) => { const c = [...document.querySelectorAll('#metasLista [data-act="ver-meta"]')].find((x) => x.textContent.includes(n)); return c ? c.dataset.id : null; }, nome);
const ARRUMAR24 = () => Object.assign({ cartaoNoPlanoDesde: "2027-03", compras: [VELHA("c1"), VELHA("c2", { desc: "Streaming", valorParcela: 30, parcelas: 0, inicio: "2026-10", criado: 2 }),
  VELHA("c4", { desc: "Mochila", valorParcela: 45, parcelas: 4, inicio: "2027-03", criado: 4 })] }, DUAS);
const semSobraT = (p, sel) => p.avaliar((q) => { const v = document.querySelector(q); return { pag: document.documentElement.scrollWidth - innerWidth, el: v ? v.scrollWidth - v.clientWidth : "falta",
  // fora da tela; fileiras que rolam de lado de propósito (as abas das Calculadoras no celular) ficam de fora
  fora: v ? [...v.querySelectorAll("*")].filter((e) => { if (!e.checkVisibility() || e.closest(".n-graf, .qm, svg")) return false;
    for (let a = e.parentElement; a && a !== v; a = a.parentElement) if (/auto|scroll/.test(getComputedStyle(a).overflowX)) return false; const r = e.getBoundingClientRect(); return r.right > innerWidth + 0.5 || r.left < -0.5; }).map((e) => e.className || e.id || e.tagName).slice(0, 6) : [] }; }, sel);
Object.assign(TESTES, {
  "2.4: Arrumar do Início compacto": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, ARRUMAR24());
    await p.aba("inicio");
    certo(await p.visivel("#inArrumar .n-arr-linha1"), "a linha compacta aparece no Início");
    certo(/3 coisas para arrumar/.test(await p.texto("#inArrumar .n-arr-linha1")), "com a contagem: " + await p.texto("#inArrumar .n-arr-linha1"));
    igual(await p.visivel("#inArrCorpo"), false, "o conteúdo começa fechado");
    igual(await p.visivel('#inArrumar [data-act="cx-escolher"]'), false, "as ações ficam dentro");
    igual(await p.avaliar(() => document.querySelector("#inArrumar .n-arr-linha1").getAttribute("aria-expanded")), "false", "diz que está fechado");
    certo((await p.avaliar(() => document.querySelector("#inArrumar .n-arr-linha1").getBoundingClientRect().height)) >= 44, "a linha com 44 px");
    await p.clicar("#inArrumar .n-arr-linha1");
    certo(await p.visivel("#inArrCorpo") && await p.visivel('#inArrumar [data-act="cx-escolher"][data-id="c1"]'), "tocar abre o conteúdo de hoje");
    igual(await p.avaliar(() => document.querySelector("#inArrumar .n-arr-linha1").getAttribute("aria-expanded")), "true", "e diz que abriu");
    await escolher(p, '#inArrumar select[data-compra="c1"]', "casa");
    await p.clicar('#inArrumar [data-act="cx-escolher"][data-id="c1"]');
    igual((await guardado(p)).compras.find((c) => c.id === "c1").caixinha, "casa", "a ação funciona como antes");
    certo(await p.visivel("#inArrCorpo") && /2 coisas para arrumar/.test(await p.texto("#inArrumar .n-arr-linha1")), "continua aberto, com a contagem nova: " + await p.texto("#inArrumar .n-arr-linha1"));
    await p.clicar("#inArrumar .n-arr-linha1");
    igual(await p.visivel("#inArrCorpo"), false, "tocar de novo fecha");
    // um aviso por vez: com a apresentação aberta, o Arrumar não aparece
    await p.aba("guia"); await p.clicar('#v-guia [data-act="onb-replay"]'); await p.espera(200);
    certo(await p.visivel("#inOnb .onb"), "a apresentação abriu");
    igual(await p.visivel("#inArrumar"), false, "com a apresentação, sem o Arrumar");
    await p.clicar('[data-act="onb-skip"]'); await p.espera(200);
    certo(await p.visivel("#inArrumar .n-arr-linha1"), "fechada a apresentação, o Arrumar volta");
    // prints do Início com o Arrumar fechado e aberto (o aviso de backup junto)
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); }
      for (const [w, h] of [[320, 700], [1280, 800]]) {
        await p.tamanho(w, h); await p.aba("mes"); await p.aba("inicio"); await p.espera(250);
        let r = await semSobraT(p, "#v-inicio");
        // a fileira das caixinhas sangra até a borda de propósito (margem negativa): conta a página e o que sai da tela
        certo(r.pag <= 0 && !r.fora.length, `o Início passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
        await p.print(`24-inicio-${tema}-${w}`, true);
        if (!(await p.visivel("#inArrCorpo"))) await p.clicar("#inArrumar .n-arr-linha1");
        await p.espera(150); r = await semSobraT(p, "#v-inicio");
        certo(r.pag <= 0 && !r.fora.length, `o Arrumar aberto passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
        await p.print(`24-inicio-arrumar-${tema}-${w}`, true);
        await p.clicar("#inArrumar .n-arr-linha1");
      }
    }
  },
  "2.4: meta abre a folha": async (p) => {
    await comExemplo(p); await p.aba("metas");
    // Nova meta: um botão que abre o formulário recolhido
    igual(await p.avaliar(() => document.querySelector("#dMeta").open), false, "com metas, o formulário começa recolhido");
    igual(await p.avaliar(() => document.querySelector("#mNome").checkVisibility()), false, "o formulário escondido");
    await p.clicar("#dMeta > summary");
    certo(await p.visivel("#mNome"), "Nova meta abre o formulário");
    await p.clicar("#dMeta > summary");
    const id = await idMetaT(p, "Viagem");
    certo(id, "a meta é um botão que abre a folha (data-act=ver-meta): " + await p.texto("#metasLista"));
    igual(await p.avaliar(() => document.querySelector('#metasLista [data-act="ver-meta"]').tagName), "BUTTON", "o cartão da meta é um botão");
    const soltos = await p.avaliar(() => document.querySelectorAll('#metasLista [data-act="meta-aportar"], #metasLista [data-act="meta-retirar"], #metasLista [data-act="meta-edit"], #metasLista [data-act="meta-del"], #metasLista input').length);
    igual(soltos, 0, "nenhum botão nem campo solto no cartão");
    certo((await cartaoMeta(p, "Viagem")).includes("R$ 500,00"), "o cartão mostra quanto já tem: " + await cartaoMeta(p, "Viagem"));
    await p.clicar(`#metasLista [data-act="ver-meta"][data-id="${id}"]`);
    igual(await metaAbertaT(p), true, "tocar abre a folha da meta");
    const f = await p.texto("#folhaMeta");
    for (const t of ["Viagem", "R$ 3.000,00", "R$ 500,00", "R$ 200,00", "Chega lá em", "Rende"]) certo(f.includes(t), `a folha mostra ${t}: ` + f);
    for (const a of ["meta-aportar", "meta-retirar", "meta-edit", "meta-del"]) certo(await p.visivel(`#folhaMeta [data-act="${a}"]`), "a folha tem " + a);
    // aportar pela folha: grava e a folha acompanha
    await p.digitar("#folhaMeta input", "100"); await p.clicar('#folhaMeta [data-act="meta-aportar"]');
    igual((await guardado(p)).metas.find((m) => m.id === id).atual, 600, "o aporte grava como antes");
    certo((await p.texto("#folhaMeta")).includes("R$ 600,00") && await metaAbertaT(p), "a folha continua aberta com o valor novo: " + await p.texto("#folhaMeta"));
    // voltar fecha a folha e o foco volta ao cartão
    igual(await p.avaliar(() => window.__cx.voltarUmPasso()), true, "o voltar fez alguma coisa");
    await p.espera(300);
    igual(await metaAbertaT(p), false, "o voltar fecha a folha");
    igual(await p.abaAtual(), "metas", "e continua em Metas");
    igual(await p.avaliar(() => { const a = document.activeElement; return a && a.dataset.act + ":" + a.dataset.id; }), "ver-meta:" + id, "o foco volta ao cartão");
    await p.clicar(`#metasLista [data-act="ver-meta"][data-id="${id}"]`);
    await tecla(p, "Escape"); await p.espera(300);
    igual(await metaAbertaT(p), false, "o Esc fecha a folha");
    // Editar carrega o formulário como antes
    await p.clicar(`#metasLista [data-act="ver-meta"][data-id="${id}"]`);
    await p.clicar('#folhaMeta [data-act="meta-edit"]'); await p.espera(150);
    igual(await metaAbertaT(p), false, "Editar fecha a folha");
    certo(await p.visivel("#mNome"), "o formulário abre");
    igual(await p.avaliar(() => [document.querySelector("#mNome").value, document.querySelector("#mAlvo").value, document.querySelector("#mBtn").textContent.trim()].join("|")), "Viagem|3000|Salvar meta", "a meta no formulário");
    igual(await p.avaliar(() => document.activeElement && document.activeElement.id), "mNome", "o foco no nome");
    await p.clicar('[data-act="meta-cancel"]');
    // Apagar com o segundo toque
    const n = (await guardado(p)).metas.length;
    await p.clicar(`#metasLista [data-act="ver-meta"][data-id="${id}"]`);
    await p.clicar('#folhaMeta [data-act="meta-del"]');
    igual((await guardado(p)).metas.length, n, "o primeiro toque não apaga");
    certo((await p.texto('#folhaMeta [data-act="meta-del"]')).includes("Toque de novo"), "pede o segundo toque");
    await p.clicar('#folhaMeta [data-act="meta-del"]');
    igual((await guardado(p)).metas.some((m) => m.id === id), false, "o segundo apaga");
    igual(await metaAbertaT(p), false, "e a folha fecha");
    igual(await p.avaliar(() => document.activeElement !== document.body && !!document.activeElement.closest("#v-metas")), true, "o foco fica em Metas");
    igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
  },
  "2.4: resumo da conferência fica à vista": async (p) => {
    await fixarHoje(p, "2027-03-10");
    const compras = Array.from({ length: 15 }, (_, i) => COMPRA22({ id: "c" + i, desc: "Compra " + (i + 1), valorParcela: 10 + i, parcelas: 1, partes: undefined }));
    await p.tamanho(412, 800);
    await comPessoas(p, CARTAO24({ compras }));
    await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]');
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); await p.aba("cartao"); await p.clicar('.n-fatura[data-cartao="k1"] [data-act="conferir"]'); }
      await p.avaliar(() => { const l = [...document.querySelectorAll('.n-fatura[data-cartao="k1"] .n-conf-linha')].pop(); l.scrollIntoView({ block: "center" }); }); await p.espera(150);
      const r = await p.avaliar(() => { const e = document.querySelector(".n-conf-res"), b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + Math.min(10, b.height / 2);
        const fundo = getComputedStyle(e).backgroundColor, a = /rgba\([^)]*,\s*([\d.]+)\)/.exec(fundo);
        return { top: Math.round(b.top), bottom: Math.round(b.bottom), alto: innerHeight, rolou: Math.round(scrollY), porCima: e.contains(document.elementFromPoint(x, y)), opaco: !a || Number(a[1]) === 1, fundo }; });
      certo(r.rolou > 300, "a página rolou: " + JSON.stringify(r));
      certo(r.top >= 0 && r.bottom <= r.alto, `o resumo continua à vista ao rolar (${tema}): ` + JSON.stringify(r));
      certo(r.porCima && r.opaco, `o resumo fica por cima da lista, com fundo cheio (${tema}): ` + JSON.stringify(r));
      await p.print(`24-conferir-gruda-${tema}-412`);
      // voltar com Tab (foco) a uma linha de cima: ela para abaixo do resumo, não fica tapada
      // a linha fica logo por baixo do resumo grudado (dentro da tela, mas tapada) e recebe o foco
      await p.avaliar(() => { const l = [...document.querySelectorAll('.n-fatura[data-cartao="k1"] .n-conf-linha')][2], r = document.querySelector(".n-conf-res");
        scrollBy(0, l.getBoundingClientRect().top - r.getBoundingClientRect().top - 4); l.querySelector("input").focus(); });
      await p.espera(150);
      const fz = await p.avaliar(() => { const l = [...document.querySelectorAll('.n-fatura[data-cartao="k1"] .n-conf-linha')][2].getBoundingClientRect(), r = document.querySelector(".n-conf-res").getBoundingClientRect(); return { linha: Math.round(l.top), resumo: Math.round(r.bottom) }; });
      certo(fz.linha >= fz.resumo - 1, `a linha em foco fica abaixo do resumo (${tema}): ` + JSON.stringify(fz));
    }
  },
  "2.4: telas cabem": async (p) => {
    await comExemplo(p);
    for (const tema of ["escuro", "claro"]) {
      if (tema === "claro") { await p.aba("ajustes/aparencia"); await p.clicar('#temaBox [data-tm="usar"][data-id="dia"]'); }
      for (const [w, h] of [[320, 700], [1280, 800]]) {
        await p.tamanho(w, h);
        for (const [aba, sel, nome] of [["metas", "#v-metas", "metas"], ["ajustes", "#v-ajustes", "ajustes"], ["ajustes/dados", "#v-ajustes", "ajustes-dados"], ["calc", "#v-calc", "calc"]]) {
          await p.aba("inicio"); await p.aba(aba); await p.espera(250);
          const r = await semSobraT(p, sel);
          certo(r.pag <= 0 && r.el <= 0 && !r.fora.length, `${nome} passa da largura em ${w}px (${tema}): ` + JSON.stringify(r));
          await p.print(`24-${nome}-${tema}-${w}`, true);
        }
        // a folha da meta
        await p.aba("metas"); await p.clicar('#metasLista [data-act="ver-meta"]'); await p.espera(250);
        let f = await semSobraT(p, "#folhaMeta .folha-caixa");
        certo(f.pag <= 0 && f.el <= 0 && !f.fora.length, `a folha da meta passa da largura em ${w}px (${tema}): ` + JSON.stringify(f));
        igual(await p.avaliar(() => [...document.querySelectorAll("#mtCorpo button, #mtCorpo input")].filter((b) => b.checkVisibility() && b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim() || b.tagName).join(",")), "", `alvos de toque da folha da meta em ${w}px`);
        await p.print(`24-metas-folha-${tema}-${w}`);
        await p.clicar('#folhaMeta [data-act="meta-fechar"]');
        // a folha de lançar
        await p.clicar("#fab"); await p.espera(250);
        f = await semSobraT(p, "#folhaGasto .folha-caixa");
        certo(f.pag <= 0 && f.el <= 0 && !f.fora.length, `a folha de lançar passa da largura em ${w}px (${tema}): ` + JSON.stringify(f));
        await p.print(`24-folha-${tema}-${w}`);
        await fecharFolhaT(p); await p.espera(200);
        // no PC, a lista de Lançamentos não estica até a borda
        if (w === 1280) {
          await p.aba("mes"); await mesAbaT(p, "lanc");
          const lw = await p.avaliar(() => Math.round(document.querySelector("#mesPLanc .n-lancs").getBoundingClientRect().width));
          certo(lw <= 830, "a lista de Lançamentos no PC fica estreita: " + lw);
          await p.print(`24-mes-lanc-pc-${tema}-${w}`, true);
        }
      }
    }
    // no celular a lista continua na largura toda
    await p.tamanho(412, 900); await p.aba("inicio"); await p.aba("mes"); await mesAbaT(p, "lanc");
    certo((await p.avaliar(() => document.querySelector("#mesPLanc .n-lancs").getBoundingClientRect().width)) > 360, "no celular, a lista ocupa a largura");
  },
});
Object.assign(TESTES, {
  "2.4: guia e ajudas falam dos lugares novos": async (p) => {
    await p.aba("guia"); await p.avaliar(() => document.querySelectorAll("#v-guia details").forEach((d) => { d.open = true; }));
    certo(await p.visivel("#v-guia details:last-of-type .inner"), "o guia aberto");
    const g = await p.texto("#v-guia");
    for (const t of ["Mês → Gráficos", "Conferir a fatura com o banco", "Conferir com o banco", "Mais do cartão → Meus cartões", "Mais do cartão → Quem te deve", "Toque numa compra da fatura", "Toque numa meta", "Filtros"]) certo(g.includes(t), "o guia devia falar de “" + t + "”");
    for (const t of ["Arrumar para a 2.2", "Quem te deve nesta fatura", "Em Gráficos (pelo Início", "na aba Cartão"]) certo(!g.includes(t), "o guia ainda fala de “" + t + "”");
    // toda seção com "?" tem texto de ajuda (o "?" dos Lembretes ficou vazio quando o aviso "A vencer" saiu do Início, na 2.2)
    const fonte = readFileSync(join(RAIZ, "index.html"), "utf8");
    const usados = new Set([...fonte.matchAll(/data-act="qm" data-id="([a-zA-Z]+)"/g), ...fonte.matchAll(/qm\('([a-zA-Z]+)'\)/g)].map((m) => m[1]));
    const bloco = fonte.slice(fonte.indexOf("const AJUDAS = {"), fonte.indexOf("};", fonte.indexOf("const AJUDAS = {")));
    const temAjuda = new Set([...bloco.matchAll(/^\s+([a-zA-Z]+): '/gm)].map((m) => m[1]));
    igual([...usados].filter((id) => id !== "naconta" && !temAjuda.has(id)).join(","), "", "seções com “?” sem texto de ajuda"); // naconta é montado na hora
    await p.aba("ajustes/lembretes"); await p.clicar('#v-ajustes [data-act="qm"][data-id="vencer"]');
    certo(await p.visivel('.qmtxt[data-for="vencer"]'), "a ajuda dos Lembretes à vista");
    certo((await p.texto('.qmtxt[data-for="vencer"]')).includes("Contas do mês"), "a ajuda dos Lembretes diz onde ficam as contas: " + await p.texto('.qmtxt[data-for="vencer"]'));
  },
});
/* ---------- 2.4: retrocompatibilidade com a 2.1 (a versão que está na Play; quem atualiza pula a 2.2 e a 2.3) ---------- */
// A 2.1.0 é o commit 387045a (fixo de propósito: quando a 2.4 for para a main, "main" deixa de ser a 2.1)
const COMMIT21 = "387045a";
const ARQ21 = join(RAIZ, "testes", "tmp-versao-2-1-compat.html");
const gravar21 = async () => {
  const env = { ...process.env }; for (const v of ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"]) delete env[v];
  const r = spawnSync("git", ["show", COMMIT21 + ":index.html"], { cwd: RAIZ, env, maxBuffer: 64 * 1024 * 1024 });
  certo(r.status === 0, `git show ${COMMIT21}:index.html falhou (o commit da 2.1 precisa existir; no CI, checkout com fetch-depth: 0): ` + String(r.stderr));
  certo(/const VERSION = '2\.1\.0'/.test(String(r.stdout)), "o arquivo extraído devia ser a 2.1.0");
  await writeFile(ARQ21, r.stdout);
};
const irPara = async (p, caminho, nome) => {
  await p.avaliar((c) => { location.href = c; }, caminho); await p.espera(700);
  certo(await p.ate((c) => location.pathname === c && document.readyState === "complete" && !!window.TemaCx, caminho), nome + " não abriu");
};
// o backup exportado pelo botão "Exportar backup" (a página guarda o arquivo em vez de baixar)
const exportado = async (p) => {
  await p.avaliar(() => { if (window.__blobs) return; const o = URL.createObjectURL; window.__blobs = []; URL.createObjectURL = (b) => { window.__blobs.push(b); return o.call(URL, b); }; HTMLAnchorElement.prototype.click = function () {}; });
  await p.aba("ajustes/dados"); await p.avaliar(() => document.querySelector('#v-ajustes [data-act="exp"]').click()); await p.espera(300);
  const txt = await p.avaliar(async () => { const b = (window.__blobs || []).pop(); return b ? await b.text() : null; });
  certo(txt && txt.includes("caixinhas"), "o backup devia ser exportado"); return JSON.parse(txt);
};
// gasto e limite de cada caixinha num mês, pela conta do app
const porCx = (p, k) => p.avaliar((k) => { const r = window.__cx.resumoMes(k); return Object.fromEntries(Object.entries(r.por).map(([id, x]) => [id, [x.gasto, x.limite]])); }, k);
Object.assign(TESTES, {
  "2.4: quem vem da 2.1 abre a 2.4 com tudo no lugar": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await gravar21();
    try {
      // 1) a 2.1 abre os dados e grava do jeito dela (lançar um gasto grava o estado inteiro)
      await irPara(p, "/testes/tmp-versao-2-1-compat.html", "a 2.1");
      const e21 = ESTADO21(undefined); delete e21.tabelas; // a 2.1 põe as tabelas dela
      e21.meses["2027-01"] = { gastos: [{ id: "j1", valor: 80, descricao: "Farmácia", caixinha: "casa", forma: "Débito", data: "2027-01-12", criado: 1 },
        GCRED("j2", 120, "2027-01-20", { descricao: "Tênis" })], entradas: [{ id: "e0", valor: 2800, descricao: "Salário", data: "2027-01-05", criado: 1 }] };
      await p.avaliar((e) => { localStorage.clear(); localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(e)); }, e21);
      await p.recarregar();
      certo(await p.avaliar(() => !!document.querySelector("#fCompra")), "a página devia ser a 2.1 (tem o formulário #fCompra)");
      await lancar(p, 12.34, "Padaria"); await p.espera(200);
      const antes = await guardado(p);
      certo(antes.meses["2027-03"].gastos.some((g) => g.descricao === "Padaria"), "a 2.1 gravou o gasto novo");
      for (const k of ["cartaoNoPlanoDesde", "avisoContas", "contas", "arrumarVisto", "renda", "fatias", "conferencia"]) igual(k in antes, false, "a 2.1 não grava " + k);
      igual(antes.compras.length + "|" + antes.pessoas.length + "|" + antes.dividas.length + "|" + antes.metas.length + "|" + antes.fixos.length + "|" + antes.cartoes.length, "5|2|1|1|2|2", "o que a 2.1 tem");
      // contas dos meses passados pela 2.1 (antes do corte do cartão as compras do cartão não pesam em caixinha nenhuma)
      const soma = (k, cx) => Math.round(antes.meses[k].gastos.filter((g) => g.caixinha === cx).reduce((a, g) => a + g.valor, 0) * 100) / 100;
      const lim = (k, cx) => ((antes.meses[k].limites || {})[cx] ?? antes.limitesPadrao[cx]);
      // PIN 1234 e backup de 3 dias atrás, feitos na 2.1
      await p.avaliar(async () => {
        const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("sal21:1234"));
        localStorage.setItem("caixinhas-orologia-pin", JSON.stringify({ h: [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""), salt: "sal21", m: "s", n: 4, tempo: 0 }));
        localStorage.setItem("caixinhas-orologia-backup", JSON.stringify(Date.now() - 3 * 86400000));
      });
      // 2) a mesma pessoa abre a 2.4
      await irPara(p, "/index.html", "a 2.4");
      certo(await p.visivel("#trava"), "com o PIN da 2.1, a 2.4 abre travada");
      for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`);
      await p.espera(500);
      igual(await p.visivel("#trava"), false, "o PIN da 2.1 destrava a 2.4");
      await p.avaliar(() => window.__cx.avisoContasOk()); // algo que grava o estado inteiro: o que mudou só na memória vai junto
      const depois = await guardado(p);
      conferirIntacto(antes, depois, "2.1 → 2.4");
      igual(canon(depois.meses["2027-03"].gastos), canon(antes.meses["2027-03"].gastos), "os gastos do mês atual (fixos já lançados) iguais");
      igual(JSON.stringify(Object.keys(depois).filter((k) => !(k in antes)).sort()), JSON.stringify(["avisoContas", "cartaoNoPlanoDesde"]), "só os campos novos esperados");
      igual(depois.cartaoNoPlanoDesde, "2027-03", "o cartão entra no plano a partir do mês atual");
      for (const k of ["2027-01", "2027-02"]) {
        const r = await porCx(p, k);
        for (const cx of ["lazer", "casa"]) igual(canon(r[cx]), canon([soma(k, cx), lim(k, cx)]), `gasto e limite de ${cx} em ${k}`);
      }
      igual(canon((await porCx(p, "2027-03")).lazer), canon([soma("2027-03", "lazer"), 650]), "o limite de um mês só (março) continua");
      // na tela: fevereiro no Mês mostra o mesmo gasto e a mesma sobra
      igual(canon(await gastoDe(p, "2027-02")), canon([soma("2027-02", "lazer"), lim("2027-02", "lazer") - soma("2027-02", "lazer")]), "Lazer de fevereiro na tela");
      await p.aba("inicio");
      certo(await p.visivel("#inArrumar"), "o Arrumar aparece para quem vem da 2.1");
      await abrirArrT(p);
      const arr = await p.texto("#inArrumar");
      certo(arr.includes("Arrumar o cartão no plano") && !/2\.2/.test(arr), "quem pula a 2.2 não lê sobre uma versão que não teve: " + arr);
      await p.aba("cartao");
      const cart = await p.texto("#v-cartao");
      certo(cart.includes("Nubank") && cart.includes("Inter"), "os dois cartões no Cartão: " + cart.slice(0, 200));
      await p.aba("ajustes/dados");
      certo((await p.texto("#ajOnde")).includes("Último backup: há 3 dias"), "a data do último backup da 2.1 continua lida: " + await p.texto("#ajOnde"));
      const bkp = await exportado(p);
      for (const k of Object.keys(depois)) igual(canon(bkp[k]), canon(depois[k]), "o backup exportado traz " + k);
      // 3) abrir de novo não muda nada
      await p.recarregar();
      for (const d of "1234") await p.clicar(`#trava [data-tk="${d}"]`);
      await p.espera(400);
      await p.avaliar(() => window.__cx.avisoContasOk());
      igual(canon(await guardado(p)), canon(depois), "abrir de novo não muda nada");
      igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
    } finally { await rm(ARQ21, { force: true }); }
  },
  "2.4: backup da 2.4 aberto pela 2.1 não perde nada": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await gravar21();
    try {
      // 1) um backup de verdade da 2.4, com tudo o que a 2.2, a 2.3 e a 2.4 acrescentaram
      const novos = { cartaoNoPlanoDesde: "2027-03", avisoContas: "2027-03-09", arrumarVisto: ["c9"], renda: 3000, rendaDesde: "2027-03", fatias: { lazer: 40 },
        conferencia: { "k1|2027-03": { itens: ["c1"], banco: 160, em: "2027-03-09" } } };
      const mes = { renda: 3500, fatias: { lazer: 25 }, contas: { "c:k1": { pago: "2027-03-10", valor: 100 } } };
      await p.avaliar((e) => { localStorage.clear(); localStorage.setItem("caixinhas-orologia-v1", JSON.stringify(e)); }, Object.assign({ onboarded: true, guiaVisto: true, ...LAZER,
        cartoes: [{ id: "k1", nome: "Nubank", fecha: 1, vence: 10 }], compras: [COMPRA22({ data: "2027-03-02" }), { id: "s9", cartao: "k1", desc: "Streaming", valorParcela: 39.9, parcelas: 0, inicio: "2027-02", caixinha: "lazer", diaCobranca: 15 }], pessoas: [{ nome: "Ana" }],
        meses: { "2027-03": Object.assign({ gastos: [{ id: "g1", valor: 40, descricao: "Cinema", caixinha: "lazer", forma: "Pix", data: "2027-03-02", criado: 1 }] }, mes) } }, novos));
      await p.recarregar();
      const b24 = await exportado(p);
      igual(canon(Object.fromEntries(Object.keys(novos).map((k) => [k, b24[k]]))), canon(novos), "o backup da 2.4 tem os campos novos");
      // 2) a 2.1 abre esse backup e grava (lançar um gasto)
      await irPara(p, "/testes/tmp-versao-2-1-compat.html", "a 2.1");
      certo(await p.avaliar(() => !!document.querySelector("#fCompra")), "a página devia ser a 2.1 (tem o formulário #fCompra)");
      await importarBackup(p, b24);
      await p.aba("inicio"); await lancar(p, 20, "Pão"); await p.espera(200);
      const s = await guardado(p);
      certo(s.meses["2027-03"].gastos.some((g) => g.descricao === "Pão"), "a 2.1 gravou o gasto novo");
      const confere = (o, nome) => {
        for (const k of Object.keys(b24).filter((k) => k !== "meses")) igual(canon(o[k]), canon(b24[k]), `${nome}: campo ${k}`);
        const a = b24.meses["2027-03"], d = o.meses["2027-03"];
        for (const c of Object.keys(a).filter((c) => c !== "gastos")) igual(canon(d[c]), canon(a[c]), `${nome}: 2027-03.${c}`);
        igual(canon(d.gastos.slice(0, a.gastos.length)), canon(a.gastos), `${nome}: gastos de antes`);
      };
      confere(s, "a 2.1 guarda");
      // 3) o backup que a 2.1 exporta volta para a 2.4 com tudo
      const b21 = await exportado(p);
      confere(b21, "a 2.1 exporta");
      await irPara(p, "/index.html", "a 2.4");
      await importarBackup(p, b21);
      const v = await guardado(p);
      confere(v, "a 2.4 lê de volta");
      certo(v.meses["2027-03"].gastos.some((g) => g.descricao === "Pão"), "o gasto lançado na 2.1 chega à 2.4");
      igual(p.erros.length, 0, "sem erro na página: " + p.erros.join(" | "));
    } finally { await rm(ARQ21, { force: true }); }
  },
});
// 2.5: parcela atual, dia da cobrança, nome genérico, limites do mês à vista, tela de limites que não perde o digitado, reserva de color-mix
Object.assign(TESTES, {
  "2.5: parcela atual N de M lança a compra que já está andando": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01" }, LAZER));
    await p.clicar("#fab");
    await p.digitar("#gValor", "100"); await p.digitar("#gDesc", "TV");
    await escolher(p, "#gForma", "Crédito");
    certo(await p.visivel("#gAtual"), "o campo da parcela atual aparece em Crédito");
    await escolher(p, "#gTipo", "parcela"); await p.digitar("#gParc", "10"); await p.digitar("#gAtual", "3");
    igual(await p.avaliar(() => document.querySelector("#gFatura").value), "2027-04", "a fatura é a de agora");
    const prev = await p.texto("#gPrev");
    certo(/parcela 3 de 10/i.test(prev) && /fevereiro de 2027/i.test(prev) && /novembro de 2027/i.test(prev), "o aviso diz a parcela, quando começou e quando acaba: " + prev);
    await enviar(p, "#fGasto");
    certo((await p.texto("#toast")).includes("Parcela 3 de 10 lançada na fatura de abril"), "o aviso fala da fatura escolhida: " + await p.texto("#toast"));
    const c = (await guardado(p)).compras[0];
    igual([c.inicio, c.parcelas, c.valorParcela].join("|"), "2027-02|10|100", "a compra começa duas faturas antes");
    igual("atual" in c, false, "a parcela atual não vira campo novo");
    igual((await gastoDe(p, "2027-04"))[0], 100, "a 3ª parcela pesa em abril");
    igual((await gastoDe(p, "2027-11"))[0], 100, "a 10ª em novembro");
    igual((await gastoDe(p, "2027-12"))[0], 0, "e acaba aí");
    // a folha volta com a parcela atual 1
    await p.clicar("#fab"); await escolher(p, "#gForma", "Crédito");
    igual(await p.avaliar(() => document.querySelector("#gAtual").value), "1", "a parcela atual volta a 1");
  },
  "2.5: parcela atual maior que o total não salva": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01" }, LAZER));
    await p.clicar("#fab");
    await p.digitar("#gValor", "100"); await p.digitar("#gDesc", "TV"); await escolher(p, "#gForma", "Crédito");
    await p.digitar("#gParc", "4"); await p.digitar("#gAtual", "6");
    certo(/passa do total/i.test(await p.texto("#gPrev")), "o aviso explica: " + await p.texto("#gPrev"));
    await enviar(p, "#fGasto");
    igual(((await guardado(p)).compras || []).length, 0, "nada gravado");
    certo(/passa do total/i.test(await p.texto("#toast")), "o toque em Lançar avisa: " + await p.texto("#toast"));
    // assinatura não tem parcela atual
    await marcar(p, "#gAss");
    igual(await p.visivel("#gAtual"), false, "assinatura esconde a parcela atual");
  },
  "2.5: assinatura guarda o dia da cobrança": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01" }, LAZER));
    await p.clicar("#fab");
    await p.digitar("#gValor", "39,90"); await p.digitar("#gDesc", "Streaming"); await escolher(p, "#gForma", "Crédito");
    igual(await p.visivel("#gDiaL"), false, "o dia só aparece em assinatura");
    await marcar(p, "#gAss");
    certo(await p.visivel("#gDiaL"), "assinatura mostra o dia da cobrança");
    await p.digitar("#gDia", "15");
    await enviar(p, "#fGasto");
    certo(((await guardado(p)).compras || []).length === 1, "a assinatura foi gravada: " + await p.texto("#toast") + " / " + await p.texto("#gPrev"));
    const c = (await guardado(p)).compras[0];
    igual(c.diaCobranca, 15, "o dia gravado");
    await p.aba("cartao");
    certo((await p.texto("#cartAssin")).includes("dia 15"), "a lista de assinaturas mostra o dia: " + await p.texto("#cartAssin"));
    await verCompraT(p, c.id);
    certo((await p.texto("#folhaCompra")).includes("dia 15"), "o detalhe mostra o dia: " + await p.texto("#folhaCompra"));
    await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.avaliar(() => document.querySelector("#gDia").value), "15", "editar traz o dia");
    await p.digitar("#gDia", ""); await enviar(p, "#fGasto");
    igual("diaCobranca" in (await guardado(p)).compras[0], false, "apagar o dia tira o campo");
  },
  "2.5: dia da cobrança inválido no backup sai ao ler": async (p) => {
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01", compras: [
      { id: "s1", cartao: "k1", desc: "A", valorParcela: 10, parcelas: 0, inicio: "2027-01", caixinha: "lazer", diaCobranca: 40 },
      { id: "s2", cartao: "k1", desc: "B", valorParcela: 10, parcelas: 0, inicio: "2027-01", caixinha: "lazer", diaCobranca: "abc" },
      { id: "s3", cartao: "k1", desc: "C", valorParcela: 10, parcelas: 0, inicio: "2027-01", caixinha: "lazer", diaCobranca: 7 }] }, LAZER));
    await p.avaliar(() => window.__cx.avisoContasOk());
    const cs = (await guardado(p)).compras;
    igual(cs.map((c) => ("diaCobranca" in c ? c.diaCobranca : "-")).join(","), "-,-,7", "só o dia válido fica");
  },
  "2.5: nome genérico em De quem é pede o nome de quem é": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01", pessoas: [{ nome: "Terceiros" }, { nome: "Ana" }] }, LAZER));
    await p.clicar("#fab"); await escolher(p, "#gForma", "Crédito");
    igual(await p.visivel("#gDonoGen"), false, "sem aviso para Minha");
    await escolher(p, "#gDono", await p.avaliar(() => [...document.querySelectorAll("#gDono option")].find((o) => o.textContent === "Terceiros").value));
    certo(await p.visivel("#gDonoGen"), "Terceiros mostra o aviso");
    certo(/nome de quem/i.test(await p.texto("#gDonoGen")), "o aviso pede o nome: " + await p.texto("#gDonoGen"));
    await escolher(p, "#gDono", await p.avaliar(() => [...document.querySelectorAll("#gDono option")].find((o) => o.textContent === "Ana").value));
    igual(await p.visivel("#gDonoGen"), false, "um nome de verdade não tem aviso");
    await escolher(p, "#gDono", "__nova"); await p.digitar("#gDonoNovo", "outros");
    certo(await p.visivel("#gDonoGen"), "nome novo genérico também avisa");
    await fecharFolhaT(p);
    await p.aba("cartao"); await p.avaliar(() => { document.querySelector("#dPessoas").open = true; });
    certo(/renomeie|renomear/i.test(await linhaPessoa(p, "Terceiros")), "a pessoa Terceiros sugere renomear: " + await linhaPessoa(p, "Terceiros"));
    igual(/renomeie|renomear/i.test(await linhaPessoa(p, "Ana")), false, "Ana não");
  },
  "2.5: o Mês avisa quando tem limites só dele": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ meses: { "2027-03": { gastos: [], limites: { lazer: 700 } } } }, LAZER));
    await p.aba("mes");
    certo(await p.visivel("#mesAjuste"), "março tem limite próprio: aviso à vista");
    const t = await p.texto("#mesAjuste");
    certo(/só deste mês|só neste mês/i.test(t) && t.includes("Lazer"), "o aviso diz qual caixinha: " + t);
    await p.clicar('#mesAjuste [data-act="lim-reset"]');
    certo(await p.visivel("#mesAjuste") && /toque de novo/i.test(await p.texto("#mesAjuste")), "o primeiro toque só arma");
    igual((await guardado(p)).meses["2027-03"].limites.lazer, 700, "e não apaga nada");
    await p.clicar('#mesAjuste [data-act="lim-reset"]');
    igual(await p.visivel("#mesAjuste"), false, "voltar ao padrão tira o aviso");
    igual("limites" in (await guardado(p)).meses["2027-03"], false, "e tira o limite do mês");
    await p.clicar('#v-mes [data-act="mes-next"]');
    igual(await p.visivel("#mesAjuste"), false, "abril sem ajuste, sem aviso");
  },
  "2.5: o Mês avisa a renda ajustada só neste mês": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23({ meses: { "2027-03": { gastos: [], renda: 4000 } } }));
    await p.aba("mes");
    certo(await p.visivel("#mesAjuste"), "renda própria do mês: aviso à vista");
    certo(/renda/i.test(await p.texto("#mesAjuste")), "o aviso fala da renda: " + await p.texto("#mesAjuste"));
  },
  "2.5: limite igual ao padrão não conta como ajuste": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ meses: { "2027-03": { gastos: [], limites: { lazer: 500 } } } }, LAZER));
    await p.aba("mes");
    igual(await p.visivel("#mesAjuste"), false, "o mesmo valor do padrão não avisa");
  },
  "2.5: Ajustes › Caixinhas explica o padrão e o do mês": async (p) => {
    await comPessoas(p, LAZER);
    await p.aba("ajustes/caixinhas");
    const t = await p.texto('.aj-parte[data-parte="caixinhas"]');
    certo(/vale para todos os meses/i.test(t) && /só um mês|só este mês/i.test(t), "a explicação aparece: " + t.slice(0, 300));
  },
  "2.5: trocar Só este mês e Padrão não perde o que foi digitado": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23()); await abrirLimites(p);
    await p.digitar("#limRendaV", "4200"); await p.digitar('#limInputs [data-pct="a"]', "45");
    await p.clicar("#limS2 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value), "3000", "Padrão mostra a renda padrão");
    await p.digitar("#limRendaV", "3100");
    await p.clicar("#limS1 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value + "|" + document.querySelector('#limInputs [data-pct="a"]').value), "4200|45", "Só este mês volta com o que foi digitado");
    await p.clicar("#limS2 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value), "3100", "e o Padrão também");
    await p.clicar("#limS1 + label"); await enviar(p, "#fLim");
    igual((await guardado(p)).meses["2027-03"].renda, 4200, "salva o do mês");
    await p.clicar("#limS2 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value), "3000", "depois de salvar, o rascunho do Padrão some");
  },
  "2.5: fatia que não é número avisa e não salva": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23()); await abrirLimites(p);
    await p.digitar('#limInputs [data-pct="b"]', "abc");
    certo(await p.visivel("#limRuim"), "aviso da fatia ruim");
    certo((await p.texto("#limRuim")).includes("Lazer"), "diz qual caixinha: " + await p.texto("#limRuim"));
    igual(await p.avaliar(() => document.querySelector('#fLim button[type="submit"]').disabled), true, "Salvar fica desligado");
    await enviar(p, "#fLim");
    igual("2027-03" in (await guardado(p)).meses, false, "nada gravado");
    await p.digitar('#limInputs [data-pct="b"]', "");
    igual(await p.visivel("#limRuim"), false, "vazio vale 0% sem aviso");
  },
  "2.5: renda acima do teto tem aviso próprio": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23()); await abrirLimites(p);
    await p.digitar("#limRendaV", "2000000000"); await enviar(p, "#fLim");
    certo(/acima|bilhão/i.test(await p.texto("#toast")), "avisa que passou do teto: " + await p.texto("#toast"));
  },
  "2.5: folha com parcela atual e aviso do Mês em celular e PC (prints)": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01", pessoas: [{ nome: "Terceiros" }], meses: { "2027-03": { gastos: [], limites: { lazer: 700 } } } }, LAZER));
    for (const [w, h] of [[360, 780], [320, 640], [1280, 800]]) {
      await p.tamanho(w, h); await p.espera(150);
      await p.aba("mes"); await p.avaliar(() => document.querySelector("#mesAjuste").scrollIntoView({ block: "center" }));
      const sobra = await p.avaliar(() => document.querySelector("#mesAjuste").scrollWidth - document.querySelector("#mesAjuste").clientWidth);
      certo(sobra <= 0, `o aviso do Mês estoura ${sobra}px em ${w}`);
      await p.print(`25-mes-ajuste-${w}`);
      await p.clicar("#fab"); await p.digitar("#gValor", "100"); await escolher(p, "#gForma", "Crédito"); await p.digitar("#gParc", "10"); await p.digitar("#gAtual", "3");
      await escolher(p, "#gDono", "p:Terceiros");
      const larg = await p.avaliar(() => { const f = document.querySelector("#fGasto"); return f.scrollWidth - f.clientWidth; });
      certo(larg <= 0, `a folha estoura ${larg}px em ${w}`);
      await p.avaliar(() => document.querySelector("#gAtual").scrollIntoView({ block: "center" }));
      await p.print(`25-folha-parcela-atual-${w}`);
      await fecharFolhaT(p);
    }
  },
  "2.5: parcela atual com a data antiga da compra usa a fatura de hoje": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01" }, LAZER));
    await p.clicar("#fab"); await p.digitar("#gValor", "100"); await p.digitar("#gDesc", "TV"); await escolher(p, "#gForma", "Crédito");
    await escolher(p, "#gData", "2026-12-20"); await escolher(p, "#gTipo", "parcela"); await p.digitar("#gParc", "10"); await p.digitar("#gAtual", "3");
    igual(await p.avaliar(() => document.querySelector("#gFatura").value), "2027-04", "a fatura é a de hoje, não a da data da compra");
    await enviar(p, "#fGasto");
    igual((await guardado(p)).compras[0].inicio, "2027-02", "o começo conta a partir da fatura de hoje");
  },
  "2.5: parcela atual não muda o que já saiu da conta": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01", compras: [{ id: "c0", cartao: "k1", desc: "Fone", valorParcela: 50, parcelas: 5, inicio: "2027-01", caixinha: "lazer", dono: "" }] }, LAZER));
    const antes = await p.avaliar(() => window.__cx.contasDoMes("2027-02").find((c) => c.id === "c:k1"));
    igual(antes.estado + "|" + antes.valor, "considerada|50", "a fatura de fevereiro já venceu e conta como paga");
    await p.clicar("#fab"); await p.digitar("#gValor", "100"); await p.digitar("#gDesc", "TV"); await escolher(p, "#gForma", "Crédito");
    await escolher(p, "#gTipo", "parcela"); await p.digitar("#gParc", "10"); await p.digitar("#gAtual", "3"); await enviar(p, "#fGasto");
    const s = await guardado(p);
    igual(s.meses["2027-02"].contas["c:k1"].valor, 50, "fevereiro guarda o que saiu da conta (50), não a fatura nova (150)");
    igual((await gastoDe(p, "2027-02"))[0], 150, "mas a caixinha de fevereiro mostra a parcela da compra");
  },
  "2.5: editar compra não mostra a parcela atual": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, Object.assign({ cartaoNoPlanoDesde: "2027-01", compras: [COMPRA22({ partes: undefined })] }, LAZER));
    await p.aba("cartao"); await verCompraT(p, "c1"); await p.clicar('#folhaCompra [data-act="compra-edit"]');
    igual(await p.visivel("#gAtual"), false, "na edição a fatura é a do começo: sem parcela atual");
  },
  "2.5: renda e fatias iguais às padrão não contam como ajuste": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23({ meses: { "2027-03": { gastos: [], renda: 3000, fatias: { a: 50, b: 30, c: 20, sumiu: 10 } } } }));
    await p.aba("mes");
    igual(await p.visivel("#mesAjuste"), false, "os mesmos números do padrão não avisam");
  },
  "2.5: rascunho da tela de limites some quando outro caminho grava": async (p) => {
    await fixarHoje(p, "2027-03-10");
    await comPessoas(p, RENDAT23()); await abrirLimites(p);
    await p.digitar("#limRendaV", "4200"); await p.clicar("#limS2 + label");
    await p.avaliar(() => window.__cx.salvarRendaMes("2027-03", { renda: 3600 }));
    await p.clicar("#limS1 + label");
    igual(await p.avaliar(() => document.querySelector("#limRendaV").value), "3600", "vale o que foi gravado, não o rascunho");
  },
  "2.5: sem color-mix o vidro ganha cor de verdade": async (p) => {
    await p.injetar(`(() => { const s = CSS.supports.bind(CSS); CSS.supports = (...a) => /color-mix/.test(a.join(" ")) ? false : s(...a); })();`);
    await comPessoas(p, LAZER);
    const v = await p.avaliar(() => getComputedStyle(document.documentElement).getPropertyValue("--glass") + "|" + getComputedStyle(document.documentElement).getPropertyValue("--glass-line"));
    igual(/color-mix/.test(v), false, "o vidro não usa color-mix: " + v);
    certo(/#[0-9a-f]{6}/i.test(v), "e é uma cor de verdade: " + v);
    const css = await p.avaliar(() => [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSSupportsRule && /not/.test(r.conditionText) && /color-mix/.test(r.conditionText)).map((r) => r.cssText).join("\n"));
    for (const sel of [".box", ".n-conta", ".chips input:checked + label", ".ghost", "body"]) certo(css.includes(sel), "a reserva cobre " + sel);
  },
});
const srv = await servir();
const base = `http://127.0.0.1:${srv.address().port}`;
let cr;
try { cr = await abrirChrome(); }
catch (e) { console.log("FALHA ao começar\n      " + e.message); srv.close(); process.exit(1); }
let falhas = 0;
// um teste é uma função (movimento desligado) ou { movimento: true, fn } para testar as animações
const SO = process.argv[2]; // opcional: roda só os testes cujo nome contém este texto
for (const [nome, t] of Object.entries(TESTES).filter(([n]) => !SO || n.includes(SO))) {
  const fn = typeof t === "function" ? t : t.fn;
  const p = await novaPagina(cr, base, typeof t !== "function" && !!t.movimento, typeof t !== "function" && !!t.nativo);
  try {
    await fn(p);
    if (p.erros.length) throw new Error(p.erros.join(" | "));
    console.log("ok    " + nome);
  } catch (e) { falhas++; console.log("FALHA " + nome + "\n      " + e.message); }
  await p.fechar().catch(() => {});
}
await cr.fechar(); srv.close();
console.log(falhas ? `\n${falhas} teste(s) falharam` : `\nTodos os ${Object.keys(TESTES).length} testes passaram`);
process.exit(falhas ? 1 : 0);
