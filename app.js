// Módulo docente (D112, D114). A página só desenha e edita o pacote; as regras, a validação,
// o cálculo e o relatório ficam no Python (docente/py/modulo_docente), que roda no Pyodide.
"use strict";

const $ = (id) => document.getElementById(id);
const MODULO = (window.MODULO = { py: null, sessao: null, estado: null, fad: null, nomeFad: "" });

// ── Utilitários ───────────────────────────────────────────────────────────────────────

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (v) => (v === null || v === undefined ? "" : String(v).replace(/[&<>"']/g, (c) => ESC[c]));
const pts = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(3).replace(".", ","));
const dataBr = (iso) => (iso ? iso.split("-").reverse().join("/") : "—");

function status(texto, erro = false) {
  $("status").textContent = texto;
  $("status").classList.toggle("erro", erro);
}

// Data e hora locais com o fuso, para o relatório e o pacote (o Pyodide não sabe o fuso).
function agoraLocal() {
  const d = new Date();
  const p = (n) => String(Math.abs(n)).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:` +
    `${p(d.getMinutes())}:${p(d.getSeconds())}${off >= 0 ? "+" : "-"}${p(Math.trunc(off / 60))}:${p(off % 60)}`
  );
}

function baixar(conteudo, nome, tipo) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Deixa o navegador desenhar a mensagem antes de um trabalho longo no Python.
const respirar = () => new Promise((r) => setTimeout(r, 30));

// ── Trabalho guardado no navegador (IndexedDB) ───────────────────────────────────────

const BANCO = "fadconta-docente";

function abrirBanco() {
  return new Promise((ok, falha) => {
    const req = indexedDB.open(BANCO, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("trabalho");
    req.onsuccess = () => ok(req.result);
    req.onerror = () => falha(req.error);
  });
}

async function guardado(op, valor) {
  const db = await abrirBanco();
  return new Promise((ok, falha) => {
    const tx = db.transaction("trabalho", op === "ler" ? "readonly" : "readwrite");
    const st = tx.objectStore("trabalho");
    const req = op === "ler" ? st.get("atual") : op === "apagar" ? st.delete("atual") : st.put(valor, "atual");
    req.onsuccess = () => ok(req.result);
    req.onerror = () => falha(req.error);
  });
}

async function guardar() {
  try {
    await guardado("gravar", {
      fad: MODULO.fad,
      nome: MODULO.nomeFad,
      docente: MODULO.estado.cabecalho.docente,
      pacote: JSON.stringify(MODULO.estado.pacote),
      em: new Date().toISOString(),
    });
  } catch (e) {
    console.warn("não guardei o trabalho no navegador", e);
  }
}

// ── Python ────────────────────────────────────────────────────────────────────────────

async function carregarPython() {
  const t0 = performance.now();
  const py = await loadPyodide();
  await py.loadPackage(["beautifulsoup4"]);
  const [zip, regras, versao] = await Promise.all([
    fetch("py.zip").then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`py.zip: HTTP ${r.status}`)))),
    fetch("regras.json").then((r) => (r.ok ? r.text() : Promise.reject(new Error(`regras.json: HTTP ${r.status}`)))),
    fetch("versao.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})),
  ]);
  py.unpackArchive(zip, "zip", { extractDir: "/home/pyodide/modulo" });
  py.runPython("import sys; sys.path.insert(0, '/home/pyodide/modulo')");
  const Sessao = py.pyimport("modulo_docente").Sessao;
  MODULO.py = py;
  MODULO.sessao = Sessao(regras);
  $("versao").textContent = versao.versao ? `versão ${versao.versao}` : "versão de desenvolvimento";
  MODULO.calendario = versao.calendario || { semestres: [] };
  MODULO.resolucao = await fetch("resolucao.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return ((performance.now() - t0) / 1000).toFixed(1);
}

function chamar(metodo, ...args) {
  return JSON.parse(MODULO.sessao[metodo](...args));
}

// ── Abertura ──────────────────────────────────────────────────────────────────────────

// Abre o FAD, o trabalho salvo, ou os dois. O arquivo salvo já traz o FAD (D118); com os
// dois, vale o FAD escolhido, que precisa ser o mesmo do trabalho.
async function abrir(fadBytes, nome, pacoteTexto) {
  $("erroAbrir").textContent = "";
  status("Lendo o FAD…");
  await respirar();
  let e = null;
  if (fadBytes) {
    e = chamar("abrir_fad", MODULO.py.toPy(fadBytes), nome);
    if (e.erro) throw new Error(e.erro);
  }
  if (pacoteTexto) {
    const p = chamar("abrir_pacote", pacoteTexto);
    if (p.erro) throw new Error(`O trabalho salvo não pôde ser aberto: ${p.erro}`);
    e = p;
  }
  const fad = MODULO.sessao.fad_bytes();
  MODULO.fad = fad.toJs();
  fad.destroy();
  MODULO.nomeFad = MODULO.sessao.nome_fad;
  MODULO.fadHtml = null;
  MODULO.estado = e;
  await guardar();
  $("inicio").hidden = true;
  $("trabalho").hidden = false;
  desenhar();
  status(`FAD aberto: ${e.itens.length} itens.`);
}

async function aoAbrir() {
  const f = $("arqFad").files[0];
  const pac = $("arqPacote").files[0];
  if (!f && !pac) {
    $("erroAbrir").textContent = "Escolha o arquivo do FAD ou o trabalho salvo.";
    return;
  }
  try {
    const fad = f ? new Uint8Array(await f.arrayBuffer()) : null;
    await abrir(fad, f ? f.name : "", pac ? await pac.text() : null);
  } catch (err) {
    $("erroAbrir").textContent = err.message;
    status("Pronto.");
  }
}

async function verificarGuardado() {
  const g = await guardado("ler").catch(() => null);
  if (!g) return;
  $("retomarNome").textContent = `${g.docente || "FAD"} (${g.nome})`;
  $("retomarData").textContent = `· salvo em ${new Date(g.em).toLocaleString("pt-BR")}`;
  $("retomar").hidden = false;
  $("btnRetomar").onclick = async () => {
    try {
      await abrir(new Uint8Array(g.fad), g.nome, g.pacote);
    } catch (err) {
      $("erroAbrir").textContent = err.message;
    }
  };
  $("btnDescartar").onclick = async () => {
    if (!confirm("Descartar o trabalho guardado neste navegador?")) return;
    await guardado("apagar");
    $("retomar").hidden = true;
  };
}

// ── Atualização do pacote ────────────────────────────────────────────────────────────

// Aplica uma mudança no pacote. `mudar` recebe uma cópia e a altera. Devolve o erro, se houver.
// Com `manter`, os editores abertos não são refeitos: o salvamento automático grava sem tirar
// o cursor do campo nem apagar o que o docente está digitando.
let editoresVivos = null;

async function atualizar(mudar, { manter = false } = {}) {
  const p = structuredClone(MODULO.estado.pacote);
  mudar(p);
  const e = chamar("atualizar", JSON.stringify(p));
  if (e.erro) return e.erro;
  MODULO.estado = e;
  const foco = document.activeElement;
  const selecao = foco && typeof foco.selectionStart === "number" ? [foco.selectionStart, foco.selectionEnd] : null;
  if (manter) {
    editoresVivos = new Map();
    for (const el of $("itens").querySelectorAll(".item.aberto")) {
      const ed = el.querySelector(".editor[data-vivo]");
      if (ed) editoresVivos.set(el.dataset.id, ed);
    }
  }
  try {
    desenhar();
  } finally {
    editoresVivos = null;
  }
  if (manter && foco && foco.isConnected && foco !== document.activeElement) {
    foco.focus({ preventScroll: true });
    if (selecao) try { foco.setSelectionRange(...selecao); } catch { /* campo sem seleção */ }
  }
  await guardar();
  status("Alterações guardadas neste navegador.");
  return null;
}

function limpo(obj) {
  // Tira os campos vazios: o pacote leva só o que o docente informou.
  const saida = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === "" || v === null || v === undefined) continue;
    saida[k] = v;
  }
  return saida;
}

// ── Desenho ──────────────────────────────────────────────────────────────────────────

const abertos = new Set();

function desenhar() {
  const e = MODULO.estado;
  const c = e.cabecalho;
  $("nomeDocente").textContent = c.docente;
  $("dadosDocente").textContent =
    `${c.matricula ? `Matrícula ${c.matricula} · ` : ""}${c.solicitacao}` +
    `${c.transicao ? ` · ${c.transicao}` : ""} · interstício ${dataBr(c.intersticio[0])} a ` +
    `${dataBr(c.intersticio[1])} · FAD emitido em ${dataBr(c.periodo[1])} · ${e.nome_fad}`;
  desenharPainel(e.painel);
  const lista = (id, itens) => {
    $(id).innerHTML = itens.length ? itens.map((t) => `<li>${esc(t)}</li>`).join("") : '<li class="vazio">Nada.</li>';
  };
  $("pendencias").innerHTML = e.pendencias.length
    ? e.pendencias.map((t) => {
        const f = filtroDaPendencia(t);
        return `<li>${esc(t)}${f ? ` <button type="button" class="link pequeno" data-filtrar="${f}">ver os itens</button>` : ""}</li>`;
      }).join("")
    : '<li class="vazio">Nada.</li>';
  desenharSituacao();
  lista("avisos", e.avisos);
  $("cartaoAvisos").hidden = !e.avisos.length;
  desenharDados(e);
  desenharItens();
}

function desenharPainel(p) {
  const linhas = p.areas
    .map((a) => `<tr><td>${esc(a.nome)}</td><td class="num">${pts(a.fad)}</td><td class="num">${pts(a.docente)}</td></tr>`)
    .join("");
  $("tabPainel").innerHTML =
    `<thead><tr><th>Área</th><th class="num">FAD</th><th class="num">Declarado</th></tr></thead>` +
    `<tbody>${linhas}</tbody><tfoot><tr><th>Total</th><th class="num">${pts(p.total_fad)}</th>` +
    `<th class="num">${pts(p.total)}</th></tr></tfoot>`;
  const r = [];
  if (p.minimo !== null) {
    r.push(
      `<p>Pontuação mínima (${pts(p.minimo)}): ` +
        (p.atingiu_minimo ? '<span class="ok">atingida</span>' : `<span class="falha">faltam ${pts(p.falta)}</span>`) +
        "</p>"
    );
  }
  if (p.regra_80_20) {
    const x = p.regra_80_20;
    r.push(
      `<p>Regra 80/20: ` +
        (x.ok ? '<span class="ok">cumprida</span>' : `<span class="falha">não cumprida</span> (demais áreas ${pts(x.demais_areas)} de ${pts(x.exigido_demais)})`) +
        "</p>"
    );
  }
  const horas = (v) => (v === null ? "—" : Number(v).toFixed(1).replace(".", ","));
  r.push(
    `<p>Horas-aula: ${horas(p.horas_aula)} de ${horas(p.horas_minimas)} ` +
      (p.horas_ok ? '<span class="ok">✓</span>' : p.horas_ok === false ? '<span class="falha">abaixo</span>' : "") +
      (p.dispensa ? " (art. 89 declarado, a comissão decide)" : "") +
      "</p>"
  );
  for (const [cod, corte] of Object.entries(p.cortes)) r.push(`<p class="nota">Teto do Anexo V em ${esc(cod)}: ${pts(corte)} não contam.</p>`);
  $("requisitos").innerHTML = r.join("");
}

function desenharDados(e) {
  const p = e.pacote;
  const c = e.cabecalho;
  // Calendário letivo: só o do FadConta (D115). Semestre que falta, a chefia do IEP
  // cadastra; até lá, o docente revisa e salva, mas não gera o relatório (D117).
  desenharCalendario(e.semestres_sem_calendario);
  $("formComentario").comentario.value = p.comentario_geral || "";
  $("seloComentario").hidden = !p.comentario_geral;

  const fi = $("formIntersticio");
  $("notaIntersticio").textContent = c.intersticio_editado
    ? `Corrigido por você (no FAD: ${dataBr(c.intersticio_fad[0])} a ${dataBr(c.intersticio_fad[1])}). A comissão confirma.`
    : `Como está no FAD: ${dataBr(c.intersticio[0])} a ${dataBr(c.intersticio[1])}. Corrija só se estiver errado.`;
  fi.inicio.value = c.intersticio[0] || "";
  fi.fim.value = c.intersticio[1] || "";
  fi.justificativa.value = p.intersticio ? p.intersticio.justificativa : "";
  const fd = $("formDispensa");
  fd.justificativa.value = p.dispensa_horas_aula ? p.dispensa_horas_aula.justificativa : "";
  const tipos = e.tipos_afastamento;
  $("listaAfastamentos").innerHTML = (p.afastamentos || [])
    .map((a, n) => `<li>${esc(tipos[a.tipo] || a.tipo)}: ${dataBr(a.inicio)} a ${dataBr(a.fim)}` +
      `${a.observacao ? ` (${esc(a.observacao)})` : ""} <button type="button" class="secundario pequeno" data-tirar-afastamento="${n}">Retirar</button></li>`)
    .join("");
  for (const b of $("listaAfastamentos").querySelectorAll("button")) {
    b.onclick = () => atualizar((q) => q.afastamentos.splice(Number(b.dataset.tirarAfastamento), 1));
  }
  const sel = $("formAfastamento").tipo;
  if (!sel.options.length) sel.innerHTML = Object.entries(tipos).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
}

function textoCalendario() {
  const cal = MODULO.calendario || { semestres: [] };
  if (!cal.semestres.length) return "Esta versão do módulo não traz o calendário do FadConta.";
  return (
    `O calendário cadastrado no FadConta vai até ${esc(cal.semestres[cal.semestres.length - 1])}` +
    (cal.exportado_em ? ` (atualizado em ${dataBr(cal.exportado_em.slice(0, 10))})` : "") + "."
  );
}

function desenharCalendario(faltando) {
  $("semestres").innerHTML =
    `<div class="bloco"><h3>Semestres letivos ${linkAjuda("semestres", "semestres letivos")}</h3>` +
    `<p class="calendario-info">${textoCalendario()} As datas dos semestres vêm desse calendário, cadastrado e ` +
    "validado pela chefia do IEP.</p></div>";
  const alerta = $("alertaCalendario");
  alerta.hidden = !faltando.length;
  if (faltando.length) {
    const lista = faltando.map(esc).join(", ");
    const plural = faltando.length > 1;
    alerta.innerHTML =
      `<h2>${plural ? "Semestres letivos" : "Semestre letivo"} ${lista} sem cadastro no FadConta ${linkAjuda("semestres", "semestre sem cadastro")}</h2>` +
      `<p>O seu FAD tem itens ${plural ? "dos semestres" : "do semestre"} ${lista}, que ainda não ` +
      `${plural ? "estão" : "está"} no calendário do FadConta. ${textoCalendario()} ` +
      "<strong>Entre em contato com a chefia do IEP e peça o cadastro.</strong></p>" +
      "<p>Enquanto isso, você pode revisar os itens e <strong>salvar o arquivo de alterações</strong>. Os itens " +
      "afetados estão marcados com “semestre sem cadastro” e contam, por enquanto, com os pontos do FAD. " +
      "O relatório só pode ser gerado depois do cadastro: quando o módulo trouxer o semestre, abra de novo o " +
      "mesmo FAD com o arquivo salvo, e os pontos serão calculados com as datas validadas.</p>";
  }
  $("btnRelatorio").disabled = !MODULO.estado.pode_gerar_relatorio;
  $("btnRelatorio").title = MODULO.estado.pode_gerar_relatorio ? "" : "Disponível depois do cadastro do semestre letivo pela chefia do IEP.";
}

function ligarFormulariosDeDados() {
  const erroDe = (f) => f.querySelector(".erro");
  const fi = $("formIntersticio");
  fi.onsubmit = async (ev) => {
    ev.preventDefault();
    erroDe(fi).textContent = (await atualizar((q) => {
      q.intersticio = { inicio: fi.inicio.value, fim: fi.fim.value, justificativa: fi.justificativa.value };
    })) || "";
  };
  fi.querySelector("[data-acao=desfazer]").onclick = () => atualizar((q) => (q.intersticio = null));
  const fd = $("formDispensa");
  fd.onsubmit = async (ev) => {
    ev.preventDefault();
    erroDe(fd).textContent = (await atualizar((q) => (q.dispensa_horas_aula = { justificativa: fd.justificativa.value }))) || "";
  };
  fd.querySelector("[data-acao=desfazer]").onclick = () => atualizar((q) => (q.dispensa_horas_aula = null));
  const fc = $("formComentario");
  fc.onsubmit = async (ev) => {
    ev.preventDefault();
    const erro = await atualizar((q) => (q.comentario_geral = fc.comentario.value.trim() || null));
    erroDe(fc).textContent = erro || "";
    if (!erro) status("Comentário geral guardado. Ele vai no arquivo para a comissão.");
  };
  const fa = $("formAfastamento");
  fa.onsubmit = async (ev) => {
    ev.preventDefault();
    const erro = await atualizar((q) => {
      q.afastamentos = [...(q.afastamentos || []), limpo({ tipo: fa.tipo.value, inicio: fa.inicio.value, fim: fa.fim.value, observacao: fa.observacao.value })];
    });
    erroDe(fa).textContent = erro || "";
    if (!erro) fa.reset();
  };
}

// ── Itens ────────────────────────────────────────────────────────────────────────────

function idDe(it) {
  return it.chave !== null ? `r:${it.chave}` : `i:${it.incluido}`;
}

// ── Situação da revisão e filtros (D119) ─────────────────────────────────────────────

// Item do FAD com algum dado corrigido pelo docente (categoria, data, horas, período…).
function corrigido(it) {
  return Boolean(it.correcao || it.data_informada || it.horas_informadas !== null || (it.chave !== null && it.classificacao === "manual"));
}

// Pode ser marcado como conferido sem abrir o item (como o "confirmar em lote" do FadConta):
// sem decisão, com categoria do mapeamento (não sugerida) e com o cálculo feito.
function conferivelEmLote(it) {
  return it.chave !== null && it.decisao === "pending" && it.categoria && !it.calculo_pendente &&
    (it.classificacao === "auto" || it.classificacao === "manual");
}

// Situações da revisão: a mesma lista alimenta o cartão "Situação" e o filtro dos itens.
const SITUACOES = [
  ["pendentes", "Sem decisão", (it) => it.decisao === "pending"],
  ["confirmados", "Confirmados", (it) => it.decisao === "confirmed"],
  ["ajustados", "Pontuação ajustada", (it) => it.decisao === "modified"],
  ["removidos", "Removidos", (it) => it.decisao === "removed"],
  ["incluidos", "Incluídos por você", (it) => it.chave === null],
  ["corrigidos", "Com dado corrigido", corrigido],
  // As duas seguintes são as mesmas contagens de "Antes do relatório" (nucleo_revisao.pendencias).
  ["sem_categoria", "Sem categoria do Anexo V", (it) => !it.categoria && it.decisao !== "removed"],
  ["sugerida", "Categoria sugerida a conferir", (it) => it.classificacao === "sugerida" && it.decisao === "pending"],
  ["exige_sei", "Comprovante obrigatório não informado", (it) => it.exige_comprovante && !it.doc_sei && it.decisao !== "removed"],
  ["com_comprovante", "Com comprovante no SEI", (it) => Boolean(it.doc_sei)],
  ["comentario", "Com comentário", (it) => Boolean(it.comentario)],
  ["aviso", "Com aviso", (it) => it.avisos.length > 0],
  ["sem_calendario", "Semestre sem cadastro", (it) => Boolean(it.semestre_sem_calendario)],
];
const FILTRO = Object.fromEntries(SITUACOES.map(([k, , f]) => [k, f]));

function passaNoFiltro(it, busca, filtro) {
  if (busca) {
    const texto = `${it.codigo} ${it.subarea} ${it.descricao} ${it.categoria || ""} ${it.doc_sei} ${it.comentario}`.toLowerCase();
    if (!texto.includes(busca)) return false;
  }
  return !filtro || !FILTRO[filtro] || FILTRO[filtro](it);
}

function desenharFiltro() {
  const sel = $("filtro");
  if (sel.options.length > 1) return;
  sel.innerHTML = '<option value="">Todos</option>' + SITUACOES.map(([k, rotulo]) => `<option value="${k}">${esc(rotulo)}</option>`).join("");
}

function filtrar(chave) {
  $("filtro").value = chave;
  $("busca").value = "";
  desenharItens();
  $("cartaoItens").scrollIntoView({ behavior: "smooth", block: "start" });
}

function desenharSituacao() {
  const itens = MODULO.estado.itens;
  const total = itens.filter((it) => it.chave !== null).length;
  const decididos = itens.filter((it) => it.chave !== null && it.decisao !== "pending").length;
  const pct = total ? Math.round((100 * decididos) / total) : 100;
  let html = `<div class="progresso" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Itens do FAD com decisão"><span style="width:${pct}%"></span></div>` +
    `<p class="nota">${decididos} de ${total} itens do FAD com decisão (${pct}%).</p><ul class="situacoes">`;
  for (const [k, rotulo, f] of SITUACOES) {
    const n = itens.filter(f).length;
    if (!n && !["pendentes", "confirmados"].includes(k)) continue;
    html += `<li><button type="button" class="link" data-filtrar="${k}">${esc(rotulo)}</button><span>${n}</span></li>`;
  }
  html += "</ul>";
  const lote = itens.filter(conferivelEmLote).length;
  if (lote) {
    html += `<button type="button" class="secundario pequeno" data-conferir-lote="">Confirmar os ${lote} itens sem decisão com categoria automática</button>`;
  }
  $("situacao").innerHTML = html;
}

// As pendências do painel levam ao filtro dos itens correspondentes.
function filtroDaPendencia(texto) {
  if (/sem categoria/.test(texto)) return "sem_categoria";
  if (/categoria sugerida/.test(texto)) return "sugerida";
  if (/comprobat|SEI/.test(texto)) return "exige_sei";
  if (/semestre/i.test(texto) && /cadastro/.test(texto)) return "sem_calendario";
  return "";
}

// ── Lista dos itens ─────────────────────────────────────────────────────────────────

function soma(itens, campo) {
  return itens.reduce((t, it) => t + (it[campo] === null ? 0 : Number(it[campo])), 0);
}

// Data do item para ordenar: a corrigida pelo docente, a do FAD, a informada ou o início
// aproximado do semestre. Sem data, o item vai para o fim da subseção.
function dataParaOrdem(it) {
  const c = it.chave !== null ? entradaDoPacote(it.chave).correcao || {} : {};
  if (c.inicio) return c.inicio;
  if (c.semestre) return semestreParaData(c.semestre);
  if (it.inicio) return it.inicio;
  if (it.data_informada) return it.data_informada;
  return it.semestre ? semestreParaData(it.semestre) : "";
}

function semestreParaData(semestre) {
  const m = /^(\d{4})\/(\d)$/.exec(semestre.trim());
  return m ? `${m[1]}-${m[2] === "1" ? "03" : "08"}-01` : "";
}

// Itens visíveis, agrupados por área e subseção do FAD (os grupos na ordem do FAD) e, dentro
// de cada subseção, na ordem escolhida.
function gruposVisiveis() {
  const busca = $("busca").value.trim().toLowerCase();
  const filtro = $("filtro").value;
  const ordem = $("ordem").value;
  const grupos = [];
  const porChave = new Map();
  for (const it of MODULO.estado.itens.filter((x) => passaNoFiltro(x, busca, filtro))) {
    const chave = `${it.area}|${it.subarea}`;
    let g = porChave.get(chave);
    if (!g) {
      g = { area: it.area, area_nome: it.area_nome, subarea: it.subarea, itens: [] };
      porChave.set(chave, g);
      grupos.push(g);
    }
    g.itens.push(it);
  }
  if (ordem !== "fad") {
    const sinal = ordem === "recente" ? -1 : 1;
    for (const g of grupos) {
      g.itens = g.itens
        .map((it, n) => ({ it, n, data: dataParaOrdem(it) }))
        .sort((a, b) => (!a.data || !b.data ? !a.data - !b.data || a.n - b.n : sinal * a.data.localeCompare(b.data) || a.n - b.n))
        .map((x) => x.it);
    }
  }
  // As áreas ficam juntas, na ordem em que aparecem.
  const areas = [...new Set(grupos.map((g) => g.area))];
  return areas.flatMap((a) => grupos.filter((g) => g.area === a));
}

function desenharItens() {
  desenharFiltro();
  const grupos = gruposVisiveis();
  let html = "";
  let area = null;
  grupos.forEach((g, n) => {
    if (g.area !== area) {
      area = g.area;
      html += `<h3 class="area-titulo">${esc(g.area_nome)}</h3>`;
    }
    const lote = g.itens.filter(conferivelEmLote).length;
    html += `<div class="subsecao"><h4>${esc(g.subarea)} <span class="nota">· ${g.itens.length} ${g.itens.length > 1 ? "itens" : "item"}` +
      ` · FAD ${pts(soma(g.itens, "radoc"))} · declarado ${pts(soma(g.itens, "docente"))}</span></h4>` +
      (lote ? `<button type="button" class="link pequeno" data-conferir-lote="${n}" title="Confirma os itens sem decisão desta subseção que têm categoria automática">confirmar os ${lote} sem decisão</button>` : "") +
      "</div>";
    for (const it of g.itens) html += htmlItem(it);
  });
  MODULO.grupos = grupos;
  $("itens").innerHTML = html || '<p class="vazio">Nenhum item com esse filtro.</p>';
  for (const el of $("itens").querySelectorAll(".item")) {
    el.querySelector(".resumo").onclick = (ev) => {
      if (ev.target.closest("[data-conferir]")) return;
      const id = el.dataset.id;
      const abrir = !abertos.has(id);
      abrir ? abertos.add(id) : abertos.delete(id);
      desenharItens();
      if (abrir) rolarParaItem(id);
    };
    if (!abertos.has(el.dataset.id)) continue;
    const it = MODULO.estado.itens.find((x) => idDe(x) === el.dataset.id);
    const vivo = editoresVivos && editoresVivos.get(el.dataset.id);
    if (vivo) {
      el.querySelector(".editor").replaceWith(vivo);
      refrescarEditor(vivo, it);
    } else {
      ligarEditor(el, it);
    }
  }
}

// Ao abrir um item, a linha dele fica no alto da tela, com o editor logo abaixo.
function rolarParaItem(id) {
  const el = $("itens").querySelector(`.item[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.top > window.innerHeight * 0.25) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

// Marca itens como conferidos sem abrir (decisão "confirmado"), mantendo o resto da entrada.
async function conferir(chaves) {
  const erro = await atualizar((q) => {
    q.itens = q.itens || [];
    for (const chave of chaves) {
      const d = q.itens.find((x) => x.chave === chave);
      if (d) d.decisao = "confirmado";
      else q.itens.push({ chave, decisao: "confirmado" });
    }
  });
  if (erro) status(erro, true);
  else status(chaves.length > 1 ? `${chaves.length} itens confirmados.` : "Item confirmado.");
}

document.addEventListener("click", (ev) => {
  const f = ev.target.closest("[data-filtrar]");
  if (f) return filtrar(f.dataset.filtrar);
  const c = ev.target.closest("[data-conferir]");
  if (c) {
    ev.stopPropagation();
    return conferir([c.dataset.conferir]);
  }
  const l = ev.target.closest("[data-conferir-lote]");
  if (l) {
    const itens = l.dataset.conferirLote === "" ? MODULO.estado.itens : MODULO.grupos[Number(l.dataset.conferirLote)].itens;
    const chaves = itens.filter(conferivelEmLote).map((it) => it.chave);
    const onde = l.dataset.conferirLote === "" ? "" : ` da subseção "${MODULO.grupos[Number(l.dataset.conferirLote)].subarea}"`;
    if (confirm(`Confirmar ${chaves.length} item(ns) sem decisão${onde}, com categoria automática?\n\nUse só se você conferiu esses itens: a comissão vê que você os confirmou. Itens com categoria sugerida, sem categoria ou sem cálculo ficam de fora.`)) {
      conferir(chaves);
    }
  }
});

// Categoria do Anexo V em destaque ao lado do título: código e nome; amarelo se sugerida,
// vermelho se falta.
const ROTULO_CLASSIFICACAO = { auto: "automática", sugerida: "sugerida", manual: "escolhida por você", pendente: "sem categoria" };

function seloCategoria(it) {
  if (!it.categoria) return '<span class="selo categoria falta">sem categoria</span>';
  const tipo = it.classificacao === "sugerida" ? " sugerida" : "";
  let titulo = `${it.categoria} · ${it.categoria_nome} (${ROTULO_CLASSIFICACAO[it.classificacao] || it.classificacao})`;
  if (it.categoria_trocada) titulo += `. ${textoTrocaCategoria(it)}`;
  const marca = tipo ? " · sugerida" : it.categoria_trocada ? " · trocada" : "";
  return `<span class="selo categoria${tipo}${it.categoria_trocada ? " trocada" : ""}" title="${esc(titulo)}"><b>${esc(it.categoria)}</b>` +
    `<span class="nome">${esc(it.categoria_nome)}</span>${marca}</span>`;
}

// A troca de categoria pelo docente (D138): fica registrada e aparece no relatório.
function textoTrocaCategoria(it) {
  if (!it.categoria_trocada) return "";
  if (!it.categoria_sistema) return "O sistema não tinha classificado este item; a categoria é a sua escolha.";
  const como = it.classificacao_sistema === "sugerida" ? "sugeriu" : "atribuiu";
  return `O sistema ${como} ${it.categoria_sistema} · ${it.categoria_sistema_nome}; você trocou. ` +
    "A troca vai no relatório para a comissão.";
}

function htmlItem(it) {
  const classes = ["item"];
  if (it.decisao === "removed") classes.push("removido");
  if (it.decisao === "modified") classes.push("alterado");
  if (it.chave === null) classes.push("incluido");
  if (abertos.has(idDe(it))) classes.push("aberto");
  const selos = [];
  if (it.decisao !== "pending") selos.push(`<span class="selo decisao ${it.decisao}">${esc(it.decisao_rotulo)}</span>`);
  selos.unshift(seloCategoria(it));
  if (it.semestre_sem_calendario) selos.push(`<span class="selo falta">semestre sem cadastro</span>`);
  if (corrigido(it)) selos.push('<span class="selo">corrigido</span>');
  if (it.comentario) selos.push('<span class="selo comentario">comentário</span>');
  if (it.doc_sei) selos.push(`<span class="selo sei" title="Número do documento comprobatório no SEI">comprovante SEI ${esc(it.doc_sei)}</span>`);
  else if (it.exige_comprovante && it.decisao !== "removed") selos.push('<span class="selo aviso">exige comprovante</span>');
  const datas = [it.semestre, it.inicio ? dataBr(it.inicio) + (it.fim && it.fim !== it.inicio ? ` a ${dataBr(it.fim)}` : "") : "", it.horas !== null ? `${it.horas} h` : "", it.papel]
    .filter(Boolean)
    .join(" · ");
  const id = idDe(it);
  return (
    `<div class="${classes.join(" ")}" data-id="${esc(id)}"><div class="resumo" role="button" tabindex="0" aria-expanded="${abertos.has(id)}">` +
    `<div class="codigo">${esc(it.codigo)}<div class="detalhes">${it.seq_fad ? `FAD nº ${it.seq_fad}` : "incluído"}</div></div>` +
    `<div><div class="titulo">${esc(it.titulo)} ${selos.join("")}</div><div class="detalhes">${esc(it.subarea)}${datas ? ` · ${esc(datas)}` : ""}` +
    ` · ${esc(it.situacao)}</div>` +
    (it.avisos.length ? `<ul class="avisos">${it.avisos.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : "") +
    `</div><div class="pontos"><small>FAD</small>${pts(it.radoc)}</div><div class="pontos"><small>Anexo V</small>${pts(it.calculado)}</div>` +
    `<div class="pontos"><small>Declarado</small><strong>${pts(it.docente)}</strong>` +
    (it.chave !== null && it.decisao === "pending" && it.categoria
      ? `<button type="button" class="conferir" data-conferir="${esc(it.chave)}" title="Os dados e a pontuação estão certos: confirma o item sem abri-lo">✓ Confirmar</button>`
      : "") +
    `</div></div>` +
    (abertos.has(id) ? `<div class="editor">${it.chave !== null ? htmlEditorRadoc(it) : htmlEditorIncluido(it)}</div>` : "") +
    "</div>"
  );
}

// ── Categoria do Anexo V ────────────────────────────────────────────────────────────
// O texto da categoria no campo começa pelo código, que é o que vale.

function rotuloCategoria(c) {
  const area = (MODULO.estado.areas.find((a) => a.codigo === c.area) || {}).nome || c.area;
  const valor = `${c.arbitrado ? "até " : ""}${String(c.valor).replace(".", ",")} por ${c.unidade}`;
  return `${c.code} · ${c.nome} (${valor}) · ${area}`;
}

// ── Campo de categoria com lista própria (D119) ─────────────────────────────────────
// A lista do navegador (<datalist>) corta o texto das sugestões e não deixa percorrer as
// opções por área. Esta mostra o texto inteiro, agrupado por área, filtra pelo que se digita
// (todas as palavras, sem acento, em qualquer ordem) e anda com as setas.

const semAcento = (t) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
let ultimoCombo = 0;

// `obrigatoria`: no item incluído. No item do FAD, vazio = como o sistema classificou.
function campoCategoria(atual, obrigatoria, classificacao = "") {
  const c = MODULO.estado.categorias.find((x) => x.code === atual);
  const dica = obrigatoria ? "Digite parte do nome ou do código (ex.: banca, orientação, PES.II.8), ou abra a lista" : "Sem categoria: digite parte do nome ou do código, ou abra a lista";
  const id = `categoria${++ultimoCombo}`;
  const origem = classificacao
    ? ` <span class="selo categoria origem ${esc(classificacao)}">${esc(ROTULO_CLASSIFICACAO[classificacao] || classificacao)}</span>`
    : "";
  return `<div class="campo-categoria"><label for="${id}">Categoria do Anexo V${origem} ${linkAjuda("categoria", "categoria")}</label>` +
    `<div class="combo"><textarea id="${id}" name="categoria" rows="1" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-lista" ` +
    `autocomplete="off" spellcheck="false" placeholder="${esc(dica)}"${obrigatoria ? " required" : ""}>${esc(c ? rotuloCategoria(c) : "")}</textarea>` +
    `<button type="button" class="combo-abrir" tabindex="-1" aria-label="Abrir a lista de categorias" title="Abrir a lista">▾</button>` +
    `<ul class="combo-lista" id="${id}-lista" role="listbox" aria-label="Categorias do Anexo V" hidden></ul></div></div>`;
}

function opcoesDoCombo(texto) {
  const termos = semAcento(texto).split(/\s+/).filter(Boolean);
  return MODULO.estado.categorias.filter((c) => {
    const alvo = semAcento(rotuloCategoria(c));
    return termos.every((t) => alvo.includes(t));
  });
}

function abrirCombo(campo, todas = false) {
  const lista = campo.parentElement.querySelector(".combo-lista");
  const escolhida = MODULO.estado.categorias.find((c) => rotuloCategoria(c) === campo.value);
  // Com uma categoria já escolhida no campo, abrir mostra todas, com ela marcada.
  const opcoes = todas || escolhida ? MODULO.estado.categorias : opcoesDoCombo(campo.value);
  let html = "";
  let area = null;
  opcoes.forEach((c, n) => {
    if (c.area !== area) {
      area = c.area;
      const nome = (MODULO.estado.areas.find((a) => a.codigo === c.area) || {}).nome || c.area;
      html += `<li class="combo-grupo" role="presentation">${esc(nome)}</li>`;
    }
    const valor = `${c.arbitrado ? "até " : ""}${String(c.valor).replace(".", ",")} por ${c.unidade}`;
    html += `<li role="option" id="${campo.id}-op${n}" data-codigo="${esc(c.code)}" aria-selected="${escolhida === c}">` +
      `<strong>${esc(c.code)}</strong> ${esc(c.nome)} <small>(${esc(valor)})</small></li>`;
  });
  lista.innerHTML = html || '<li class="combo-vazio" role="presentation">Nenhuma categoria com esse termo.</li>';
  lista.hidden = false;
  campo.setAttribute("aria-expanded", "true");
  marcarOpcao(campo, escolhida ? lista.querySelector('[aria-selected="true"]') : null);
}

function fecharCombo(campo) {
  const lista = campo.parentElement.querySelector(".combo-lista");
  lista.hidden = true;
  campo.setAttribute("aria-expanded", "false");
  campo.removeAttribute("aria-activedescendant");
}

function marcarOpcao(campo, op) {
  const lista = campo.parentElement.querySelector(".combo-lista");
  for (const o of lista.querySelectorAll(".ativa")) o.classList.remove("ativa");
  if (!op) return campo.removeAttribute("aria-activedescendant");
  op.classList.add("ativa");
  campo.setAttribute("aria-activedescendant", op.id);
  op.scrollIntoView({ block: "nearest" });
}

function escolherOpcao(campo, op) {
  const c = MODULO.estado.categorias.find((x) => x.code === op.dataset.codigo);
  campo.value = rotuloCategoria(c);
  campo.setCustomValidity("");
  ajustarAltura(campo);
  fecharCombo(campo);
  campo.dispatchEvent(new CustomEvent("categoria-escolhida", { bubbles: true }));
}

function ajustarAltura(campo) {
  campo.style.height = "auto";
  campo.style.height = `${campo.scrollHeight + 2}px`;
}

function ligarCombos(raiz) {
  for (const campo of raiz.querySelectorAll(".combo textarea")) {
    const lista = campo.parentElement.querySelector(".combo-lista");
    ajustarAltura(campo);
    campo.addEventListener("input", () => {
      campo.setCustomValidity("");
      ajustarAltura(campo);
      abrirCombo(campo);
    });
    campo.addEventListener("keydown", (ev) => {
      const aberta = !lista.hidden;
      const opcoes = [...lista.querySelectorAll("[role=option]")];
      const atual = lista.querySelector(".ativa");
      const i = opcoes.indexOf(atual);
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        if (!aberta) return abrirCombo(campo);
        const prox = ev.key === "ArrowDown" ? opcoes[Math.min(i + 1, opcoes.length - 1)] : opcoes[Math.max(i - 1, 0)];
        marcarOpcao(campo, prox);
      } else if (ev.key === "Enter") {
        ev.preventDefault(); // campo de uma linha: Enter escolhe, nunca quebra a linha
        if (aberta && atual) escolherOpcao(campo, atual);
        else if (aberta && opcoes.length === 1) escolherOpcao(campo, opcoes[0]);
      } else if (ev.key === "Escape" && aberta) {
        ev.preventDefault();
        ev.stopPropagation();
        fecharCombo(campo);
      }
    });
    campo.addEventListener("blur", () => setTimeout(() => {
      if (document.activeElement !== campo) fecharCombo(campo);
    }, 150));
    // Clicar na lista ou na seta não tira o foco do campo.
    lista.addEventListener("mousedown", (ev) => ev.preventDefault());
    campo.parentElement.querySelector(".combo-abrir").addEventListener("mousedown", (ev) => ev.preventDefault());
    lista.addEventListener("click", (ev) => {
      const op = ev.target.closest("[role=option]");
      if (op) escolherOpcao(campo, op);
    });
    campo.parentElement.querySelector(".combo-abrir").addEventListener("click", () => {
      if (!lista.hidden) return fecharCombo(campo);
      campo.focus();
      abrirCombo(campo, true);
    });
  }
}

// O código da categoria escolhida; "" se vazio; null (e avisa no campo) se não está na lista.
function lerCategoria(f, silencioso = false) {
  const campo = f.categoria;
  const texto = campo.value.trim();
  campo.setCustomValidity("");
  if (!texto) return "";
  const codigo = texto.split(" · ")[0].trim().toUpperCase();
  const c = MODULO.estado.categorias.find((x) => x.code.toUpperCase() === codigo);
  if (c) return c.code;
  if (silencioso) return null;
  campo.setCustomValidity("Escolha uma categoria da lista: digite parte do nome ou do código e clique numa das opções.");
  campo.reportValidity();
  return null;
}

function entradaDoPacote(chave) {
  return (MODULO.estado.pacote.itens || []).find((d) => d.chave === chave) || { chave };
}

function htmlEditorRadoc(it) {
  const d = entradaDoPacote(it.chave);
  const dec = d.decisao || "pendente";
  const marcado = (v) => (dec === v ? " checked" : "");
  const c = d.correcao || {};
  let html =
    `<div class="linha-acoes"><details><summary class="nota">Texto do FAD</summary><div class="texto-fad">${esc(it.descricao)}</div></details>` +
    `<button type="button" class="secundario pequeno" data-ver-fad="${esc(it.ancora_fad)}">Ver no FAD original</button></div>` +
    (it.memoria ? `<p class="memoria">Cálculo: ${esc(it.memoria)}</p>` : "") +
    `<form>` +
    `<fieldset><legend>Categoria e comprovante</legend><div class="linha-categoria">` +
    campoCategoria(d.categoria || it.categoria || "", false, it.categoria ? it.classificacao : "") +
    `<label>Comprovante: nº do documento no SEI ${linkAjuda("sei", "comprovante no SEI")} <input name="doc_sei" placeholder="opcional, se houver" value="${esc(d.doc_sei || "")}"></label></div>` +
    `<p class="nota troca-categoria"${it.categoria_trocada ? "" : " hidden"}>${esc(textoTrocaCategoria(it))}</p>` +
    `<p class="nota">Para trocar, apague e digite parte do nome ou do código, ou abra a lista.` +
    linkResolucao(it.categoria_referencia) +
    `</p></fieldset>`;
  if (it.aceita_data) {
    html += `<fieldset><legend>Data (o FAD não traz) ${linkAjuda("data", "data")}</legend><label>Data da atividade <input type="date" name="data_informada" value="${esc(d.data_informada || "")}"></label></fieldset>`;
  }
  if (it.aceita_horas) {
    const h = d.horas || {};
    html += secao(h.valor != null || h.justificativa, `Corrigir a carga horária <span class="nota">· no FAD: ${it.horas ?? "—"} h</span> ${linkAjuda("horas", "carga horária")}`,
      `<div class="linha-campos">` +
      `<label>Horas corretas <input type="number" min="0" max="2000" name="horas_valor" value="${esc(h.valor ?? "")}"></label>` +
      `<label style="flex:3">Por que a do FAD está errada? <input name="horas_justificativa" value="${esc(h.justificativa || "")}"></label></div>`);
  }
  // Item sem data final no FAD: o início do FAD já vem no campo, para o docente só informar o
  // fim. Sem outra mudança, o início sugerido não conta como correção.
  const inicioSugerido = inicioDoFadSemFim(it, c);
  html += secao(Object.keys(c).length > 0, `Corrigir período, semestre ou quantidade <span class="nota">· no FAD: ${esc(periodoNoFad(it))}</span> ${linkAjuda("correcao", "correção")}`,
    `<div class="linha-campos">` +
    `<label>Início <input type="date" name="c_inicio" value="${esc(c.inicio || inicioSugerido)}" data-sugerido="${esc(inicioSugerido)}"></label>` +
    `<label>Fim <input type="date" name="c_fim" value="${esc(c.fim || "")}"></label>` +
    `<label>ou semestre <input name="c_semestre" placeholder="2025/1" value="${esc(c.semestre || "")}"></label>` +
    `<label>Quantidade <input name="c_quantidade" inputmode="decimal" value="${esc(c.quantidade || "")}"></label></div>` +
    `<label>Por que o dado do FAD está errado? <input name="c_justificativa" value="${esc(c.justificativa || "")}"></label>`) +
    htmlDecisao(it, d) +
    campoComentario(d.comentario) +
    `<div class="botoes"><button type="button" data-proximo>Próximo sem decisão</button>` +
    `<button type="button" class="secundario" data-acao="limpar">Desfazer tudo neste item</button>` +
    `<button type="button" class="secundario" data-acao="fechar">Fechar</button>` +
    `<span class="salvo" role="status" aria-live="polite"></span></div><p class="erro" role="alert"></p></form>`;
  return html;
}

function inicioDoFadSemFim(it, c) {
  if (c.inicio || c.semestre || !it.inicio) return "";
  return !it.fim || it.sem_termino ? it.inicio : "";
}

function periodoNoFad(it) {
  if (it.inicio) {
    if (it.fim && it.fim !== it.inicio && !it.sem_termino) return `${dataBr(it.inicio)} a ${dataBr(it.fim)}`;
    return dataBr(it.inicio) + (it.sem_termino || !it.fim ? ", sem data final" : "");
  }
  return it.semestre ? `semestre ${it.semestre}` : "sem data";
}

// Decisão do item (D119). Sem decisão e conferido contam com os mesmos pontos calculados;
// a diferença é dizer à comissão que o item foi conferido. Com algum dado corrigido, o item
// não pode ficar "sem decisão": ao salvar, passa a conferido.
function htmlDecisao(it, d) {
  const dec = d.decisao || "pendente";
  const travado = corrigido(it);
  const op = (valor, titulo, texto, extra = "") =>
    `<label class="opcao${dec === valor ? " marcada" : ""}"><input type="radio" name="decisao" value="${valor}"${dec === valor ? " checked" : ""}${extra}>` +
    `<span><strong>${titulo}</strong><small hidden>${texto}</small></span></label>`;
  const calc = it.calculado === null ? "sem cálculo ainda" : `${pts(it.calculado)} pontos`;
  return (
    `<fieldset class="decisao"><legend>Pontuação do item ${linkAjuda("decisao", "decisão")}</legend><div class="opcoes-decisao">` +
    op("pendente", "Sem decisão", travado
      ? "Indisponível: o item tem dado corrigido por você, então fica confirmado. Para voltar, use Desfazer tudo neste item."
      : `Conta com o cálculo (${calc}). Fica na lista “sem decisão”.`, travado ? " disabled" : "") +
    op("confirmado", "Confirmar", `Conta com o cálculo (${calc}). Diz à comissão que você conferiu os dados e a categoria. Ao corrigir algum dado acima, o item fica confirmado ao salvar.`) +
    op("ajustado", "Ajustar pontos", `Você informa os pontos e o motivo${it.teto ? ` (máximo ${pts(it.teto)})` : ""}.` +
      (it.aceita_horas ? " Se o que muda é a carga horária, corrija-a no quadro Carga horária, acima: ela vale também para o mínimo de horas-aula, e o ajuste não." : "")) +
    op("removido", "Remover", "Não conta pontos. O motivo é obrigatório e aparece no relatório.") +
    `</div><p class="nota explicacao-decisao"></p><div class="linha-campos campos-decisao">` +
    `<label data-para="ajustado">Pontos ${it.teto ? `(máximo ${pts(it.teto)})` : ""} <input name="pontos" inputmode="decimal" value="${esc(d.pontos || "")}"></label>` +
    `<label data-para="ajustado removido" style="flex:3"><span data-rotulo>Motivo</span> <input name="justificativa" value="${esc(d.justificativa || "")}"></label></div></fieldset>`
  );
}

// Mostra os pontos e o motivo só quando a decisão pede.
function ajustarCamposDecisao(f) {
  const dec = f.decisao.value;
  for (const l of f.querySelectorAll(".campos-decisao [data-para]")) l.hidden = !l.dataset.para.split(" ").includes(dec);
  const r = f.querySelector("[data-rotulo]");
  if (r) r.textContent = dec === "removido" ? "Motivo da remoção" : "Motivo do ajuste";
  for (const o of f.querySelectorAll(".opcao")) o.classList.toggle("marcada", o.querySelector("input").checked);
  const marcada = f.querySelector(".opcao input:checked");
  const exp = f.querySelector(".explicacao-decisao");
  if (exp) exp.textContent = marcada ? marcada.closest(".opcao").querySelector("small").textContent : "";
}

function htmlEditorIncluido(it) {
  const d = MODULO.estado.pacote.incluidos[it.incluido];
  return (
    `<p class="memoria">${esc(it.memoria)}</p>` + formIncluido(d) +
    ""
  );
}

function formIncluido(d) {
  d = d || {};
  return (
    `<form>` +
    campoCategoria(d.categoria || "", true) +
    `<label>Descrição <textarea name="descricao" rows="2" required>${esc(d.descricao || "")}</textarea></label>` +
    `<div class="linha-campos"><label>Início <input type="date" name="inicio" value="${esc(d.inicio || "")}"></label>` +
    `<label>Fim <input type="date" name="fim" value="${esc(d.fim || "")}"></label>` +
    `<label>ou semestre <input name="semestre" placeholder="2025/1" value="${esc(d.semestre || "")}"></label>` +
    `<label>Horas <input type="number" min="0" name="horas" value="${esc(d.horas ?? "")}"></label>` +
    `<label>Quantidade <input name="quantidade" inputmode="decimal" value="${esc(d.quantidade || "1")}"></label></div>` +
    `<div class="linha-campos"><label>Comprovante: nº do documento no SEI ${linkAjuda("sei", "comprovante no SEI")} <input name="doc_sei" placeholder="opcional, se houver" value="${esc(d.doc_sei || "")}"></label>` +
    `<label>Pontos (só categoria "até X") <input name="pontos" inputmode="decimal" value="${esc(d.pontos || "")}"></label></div>` +
    `<label>Por que não está no FAD? <input name="justificativa" required value="${esc(d.justificativa || "")}"></label>` +
    campoComentario(d.comentario) +
    `<div class="botoes"><button type="submit">${d.descricao ? "Aplicar" : "Incluir"}</button>` +
    (d.descricao ? '<button type="button" class="secundario" data-acao="excluir">Excluir este item</button>' : "") +
    `<button type="button" class="secundario" data-acao="fechar">Fechar</button></div><p class="erro" role="alert"></p></form>`
  );
}

function campoComentario(texto) {
  return secao(Boolean(texto), `Comentário para a comissão <span class="nota">(opcional)</span> ${linkAjuda("comentarios", "comentário")}`,
    `<textarea name="comentario" rows="2" maxlength="4000" placeholder="Explique algo que ajude a comissão a analisar este item">${esc(texto || "")}</textarea>`);
}

// Seção do editor que fica recolhida enquanto não tem dado, para o editor caber na tela.
// Os campos de uma seção recolhida continuam no formulário.
function secao(aberta, titulo, conteudo) {
  return `<details class="secao"${aberta ? " open" : ""}><summary>${titulo}</summary><div class="secao-corpo">${conteudo}</div></details>`;
}

const num = (v) => (v.trim() === "" ? null : v.trim().replace(",", "."));

function lerIncluido(f) {
  const categoria = lerCategoria(f);
  if (categoria === null) return null;
  return limpo({
    categoria,
    descricao: f.descricao.value.trim(),
    inicio: f.inicio.value,
    fim: f.fim.value,
    semestre: f.semestre.value.trim(),
    horas: f.horas.value === "" ? null : Number(f.horas.value),
    quantidade: num(f.quantidade.value),
    pontos: num(f.pontos.value),
    justificativa: f.justificativa.value.trim(),
    doc_sei: f.doc_sei.value.trim(),
    comentario: f.comentario.value.trim(),
  });
}

// A mensagem do núcleo começa por "Item <chave>: "; no editor do próprio item, sobra o resto.
function semPrefixo(msg, it) {
  if (!msg) return "";
  for (const p of [`Item ${it.chave}: `, `Item incluído ${it.incluido + 1}: `]) {
    if (msg.startsWith(p)) msg = msg.slice(p.length);
  }
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}

function ligarEditor(el, it) {
  const id = idDe(it);
  const atual = () => MODULO.estado.itens.find((x) => idDe(x) === id) || it;
  const f = el.querySelector("form");
  el.querySelector(".editor").dataset.vivo = "1";
  ligarCombos(f);
  const erroEl = f.querySelector(".erro");
  const erro = { set textContent(m) { erroEl.textContent = semPrefixo(m, atual()); } };
  const fechar = () => {
    abertos.delete(id);
    desenharItens();
  };
  f.querySelector("[data-acao=fechar]").onclick = fechar;
  if (it.chave !== null) {
    // Salvamento automático: cada campo grava ao mudar (ao sair dele, ou ao escolher uma
    // opção); o comentário grava pouco depois de parar de digitar.
    let espera = null;
    let gravando = Promise.resolve(true);
    const salvarJa = () => {
      clearTimeout(espera);
      gravando = gravando.then(() => salvarAuto(f, atual()));
      return gravando;
    };
    const agendar = (ms = 250) => {
      clearTimeout(espera);
      espera = setTimeout(salvarJa, ms);
    };
    f.onsubmit = (ev) => ev.preventDefault();
    f.addEventListener("change", (ev) => {
      if (ev.target.name === "decisao") ajustarCamposDecisao(f);
      agendar();
    });
    f.addEventListener("categoria-escolhida", () => agendar(0));
    f.comentario.addEventListener("input", () => agendar(1200));
    ajustarCamposDecisao(f);
    f.querySelector("[data-acao=fechar]").onclick = async () => {
      const ok = await salvarJa();
      if (ok || confirm("Há campos incompletos neste item que não foram salvos. Fechar assim mesmo?")) fechar();
    };
    f.querySelector("[data-proximo]").onclick = async () => {
      if (await salvarJa()) irParaProximoSemDecisao(atual());
    };
    f.querySelector("[data-acao=limpar]").onclick = async () => {
      clearTimeout(espera);
      erro.textContent = (await atualizar((q) => (q.itens = (q.itens || []).filter((d) => d.chave !== it.chave)))) || "";
    };
  } else {
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const novo = lerIncluido(f);
      if (!novo) return;
      erro.textContent = (await atualizar((q) => (q.incluidos[it.incluido] = novo))) || "";
    };
    f.querySelector("[data-acao=excluir]").onclick = async () => {
      if (!confirm("Excluir este item incluído?")) return;
      abertos.delete(idDe(it));
      erro.textContent = (await atualizar((q) => q.incluidos.splice(it.incluido, 1))) || "";
    };
  }
}

// Lê o editor de um item do FAD e grava o que está completo. Grupo que pede justificativa ou
// motivo (correção, carga horária, ajuste, remoção) só grava completo; até lá, fica o que
// estava gravado e o editor diz o que falta. Devolve true se nada ficou pendente.
async function salvarAuto(f, it) {
  const antes = entradaDoPacote(it.chave);
  const faltas = [];
  const lida = lerCategoria(f, true);
  let categoria;
  if (lida === null) {
    faltas.push("escolha a categoria numa opção da lista");
    categoria = antes.categoria || "";
  } else {
    // O campo abre com a categoria em uso; sem troca, não é escolha do docente.
    categoria = lida === it.categoria && !antes.categoria ? "" : lida;
  }
  let dec = f.decisao.value;
  let pontos = dec === "ajustado" ? num(f.pontos.value) : null;
  let justificativa = dec === "ajustado" || dec === "removido" ? f.justificativa.value.trim() : "";
  if ((dec === "ajustado" && (pontos === null || !justificativa)) || (dec === "removido" && !justificativa)) {
    faltas.push(dec === "ajustado" ? "informe os pontos e o motivo do ajuste" : "informe o motivo da remoção");
    dec = antes.decisao || "pendente";
    pontos = antes.pontos ?? null;
    justificativa = antes.justificativa || "";
  }
  let horas = null;
  if (f.horas_valor && f.horas_valor.value !== "") {
    const just = f.horas_justificativa.value.trim();
    if (just) horas = { valor: Number(f.horas_valor.value), justificativa: just };
    else {
      faltas.push("explique por que a carga horária do FAD está errada");
      horas = antes.horas || null;
    }
  }
  // Início sugerido do FAD, sem fim nem outra mudança: não é correção.
  const sugerido = f.c_inicio.dataset.sugerido;
  const soSugerido = sugerido && f.c_inicio.value === sugerido && !f.c_fim.value &&
    !f.c_semestre.value.trim() && !f.c_quantidade.value.trim();
  const c = limpo({
    inicio: soSugerido ? "" : f.c_inicio.value,
    fim: f.c_fim.value,
    semestre: f.c_semestre.value.trim(),
    quantidade: num(f.c_quantidade.value),
  });
  let correcao = null;
  if (Object.keys(c).length) {
    const just = f.c_justificativa.value.trim();
    if (just) correcao = { ...c, justificativa: just };
    else {
      faltas.push("explique por que o dado do FAD está errado (correção)");
      correcao = antes.correcao || null;
    }
  }
  const dataInformada = f.data_informada ? f.data_informada.value : "";
  // Com algum dado corrigido, o item não fica "sem decisão" (D119).
  const corrige = (categoria && categoria !== it.categoria) || dataInformada || horas || correcao;
  if (dec === "pendente" && corrige && (categoria || it.categoria)) dec = "confirmado";
  const entrada = limpo({
    chave: it.chave,
    categoria,
    data_informada: dataInformada,
    decisao: dec === "pendente" ? "" : dec,
    pontos,
    justificativa,
    doc_sei: f.doc_sei.value.trim(),
    comentario: f.comentario.value.trim(),
  });
  if (horas) entrada.horas = horas;
  if (correcao) entrada.correcao = correcao;
  const erroEl = f.querySelector(".erro");
  const salvoEl = f.querySelector(".salvo");
  let msg = null;
  if (JSON.stringify(entrada) !== JSON.stringify({ chave: it.chave, ...antes })) {
    msg = await atualizar((q) => {
      q.itens = (q.itens || []).filter((d) => d.chave !== it.chave);
      if (Object.keys(entrada).length > 1) q.itens.push(entrada);
    }, { manter: true });
    if (!msg) salvoEl.textContent = `Salvo às ${new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.`;
  }
  erroEl.textContent = msg ? semPrefixo(msg, it) : faltas.length ? `Ainda não salvo: ${faltas.join("; ")}.` : "";
  erroEl.classList.toggle("pendente", !msg && faltas.length > 0);
  return !msg && !faltas.length;
}

// Depois de gravar, o editor vivo recebe o que mudou no item: decisão (que pode ter virado
// "confirmado"), cálculo, origem da categoria e textos das opções.
function refrescarEditor(ed, it) {
  const f = ed.querySelector("form");
  const d = entradaDoPacote(it.chave);
  const memoria = ed.querySelector(".memoria");
  if (memoria) memoria.textContent = it.memoria ? `Cálculo: ${it.memoria}` : "";
  const origem = ed.querySelector(".selo.categoria.origem");
  if (origem && it.categoria) {
    origem.className = `selo categoria origem ${it.classificacao}`;
    origem.textContent = ROTULO_CLASSIFICACAO[it.classificacao] || it.classificacao;
  }
  // Campo apagado volta a mostrar a categoria do sistema, que passou a valer.
  if (f.categoria && document.activeElement !== f.categoria && !f.categoria.value.trim() && it.categoria) {
    const c = MODULO.estado.categorias.find((x) => x.code === it.categoria);
    if (c) {
      f.categoria.value = rotuloCategoria(c);
      ajustarAltura(f.categoria);
    }
  }
  const troca = ed.querySelector(".troca-categoria");
  if (troca) {
    troca.textContent = textoTrocaCategoria(it);
    troca.hidden = !it.categoria_trocada;
  }
  if (!f.decisao) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = htmlDecisao(it, d);
  for (const novo of tmp.querySelectorAll(".opcao input")) {
    const velho = f.querySelector(`.opcao input[value="${novo.value}"]`);
    if (!velho) continue;
    velho.disabled = novo.disabled;
    velho.closest(".opcao").querySelector("small").textContent = novo.closest(".opcao").querySelector("small").textContent;
  }
  const salva = d.decisao || "pendente";
  const marcada = f.querySelector("input[name=decisao]:checked");
  // Só troca a opção marcada quando a gravação a mudou (ex.: corrigir um dado confirma).
  if (marcada && marcada.value === "pendente" && salva !== "pendente") f.querySelector(`input[name=decisao][value="${salva}"]`).checked = true;
  ajustarCamposDecisao(f);
}

// Fecha o item e abre o próximo sem decisão da lista (na ordem e no filtro atuais).
function irParaProximoSemDecisao(it) {
  abertos.delete(idDe(it));
  const lista = gruposVisiveis().flatMap((g) => g.itens);
  const daqui = lista.findIndex((x) => idDe(x) === idDe(it));
  const prox = [...lista.slice(daqui + 1), ...lista.slice(0, Math.max(daqui, 0))].find((x) => x.chave !== null && x.decisao === "pending");
  if (!prox) {
    desenharItens();
    status("Não há mais itens sem decisão nesta lista.");
    return;
  }
  abertos.add(idDe(prox));
  desenharItens();
  const el = $("itens").querySelector(`.item[data-id="${CSS.escape(idDe(prox))}"]`);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
}

function abrirNovoItem() {
  $("novoItem").innerHTML = `<div class="editor cartao"><h3>Incluir item que não está no FAD ${linkAjuda("incluir", "incluir item")}</h3>${formIncluido(null)}</div>`;
  const f = $("novoItem").querySelector("form");
  ligarCombos(f);
  f.querySelector("[data-acao=fechar]").onclick = () => ($("novoItem").innerHTML = "");
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const novo = lerIncluido(f);
    if (!novo) return;
    const erro = await atualizar((q) => (q.incluidos = [...(q.incluidos || []), novo]));
    if (erro) f.querySelector(".erro").textContent = erro.replace(/^Item incluído \d+: /, "");
    else $("novoItem").innerHTML = "";
  };
  f.categoria.focus();
}

// ── Saídas ───────────────────────────────────────────────────────────────────────────

function nomeBase() {
  const c = MODULO.estado.cabecalho;
  return `fad-${(c.matricula || c.docente || "docente").replace(/[^0-9A-Za-z]+/g, "-")}`;
}

function avisarPendencias() {
  const p = MODULO.estado.pendencias;
  return !p.length || confirm(`Ainda há pendências:\n\n- ${p.join("\n- ")}\n\nGerar assim mesmo?`);
}

async function salvarPacote() {
  const texto = MODULO.sessao.pacote_para_salvar(agoraLocal(), "módulo docente");
  baixar(texto, `${nomeBase()}.fadconta.json`, "application/json");
  status("Arquivo salvo, com o FAD dentro. É o único arquivo que a comissão precisa.");
}

function abrirRelatorio() {
  if (!avisarPendencias()) return;
  $("quadroB").srcdoc = MODULO.sessao.relatorio_html(agoraLocal());
  $("dialogoB").showModal();
}

// ── Resolução (D118) ─────────────────────────────────────────────────────────────────

// Abre o PDF compilado da resolução (o que os docentes conhecem) na página do subitem do
// Anexo V da categoria: II.8.1, senão II.8, senão II.
function linkResolucao(ref) {
  const r = MODULO.resolucao;
  if (!r || !ref) return "";
  const partes = ref.split(".");
  for (let n = partes.length; n > 0; n--) {
    const pagina = r.paginas[partes.slice(0, n).join(".")];
    if (pagina) {
      return ` <a href="${esc(r.pdf)}#page=${pagina}" target="_blank" rel="noopener" title="Abre a resolução numa nova aba">` +
        `ver na resolução (Anexo V, ${esc(ref)}, p. ${pagina} do PDF)</a>`;
    }
  }
  return "";
}

// ── FAD original (como o "ver no FAD original" do FadConta, D94) ─────────────────────────

const ESTILO_FAD =
  "<style>html{color-scheme:light;background:#fff;color:#000}" +
  ".fad-destaque td{background:#fff3b0 !important;outline:2px solid #c77700}</style>";

function verNoFad(ancora) {
  const q = $("quadroFad");
  const ir = () => {
    const d = q.contentDocument;
    for (const tr of d.querySelectorAll(".fad-destaque")) tr.classList.remove("fad-destaque");
    const tr = ancora && d.getElementById(ancora);
    if (tr) {
      tr.classList.add("fad-destaque");
      tr.scrollIntoView({ block: "center" });
    }
  };
  // Abre a janela antes de rolar: fechada, o quadro não tem tamanho e não rola.
  if (!$("dialogoFad").open) $("dialogoFad").showModal();
  if (!MODULO.fadHtml) {
    MODULO.fadHtml = MODULO.sessao.fad_html().replace(/<\/head\s*>/i, (m) => ESTILO_FAD + m);
    q.onload = ir;
    q.srcdoc = MODULO.fadHtml;
  } else {
    ir();
  }
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-ver-fad]");
  if (!b) return;
  ev.preventDefault();
  verNoFad(b.dataset.verFad);
});

// ── Ajuda (D116) ─────────────────────────────────────────────────────────────────────

function linkAjuda(ancora, rotulo) {
  return `<a class="ajuda" href="ajuda.html#${ancora}" title="Ajuda: ${esc(rotulo)}" aria-label="Ajuda: ${esc(rotulo)}">?</a>`;
}

// Abre a ajuda (ou o Anexo V) numa janela sobre a página, sem perder o trabalho; o link vai à
// seção certa.
function abrirAjuda(href, titulo = "Ajuda") {
  $("tituloConsulta").textContent = titulo;
  $("quadroAjuda").src = href;
  $("ajudaNovaAba").href = href;
  if (!$("dialogoAjuda").open) $("dialogoAjuda").showModal();
}

document.addEventListener("click", (ev) => {
  const a = ev.target.closest("a.ajuda, a[data-ajuda], a[data-consulta]");
  if (!a) return;
  ev.preventDefault();
  ev.stopPropagation();
  abrirAjuda(a.getAttribute("href"), a.dataset.consulta || "Ajuda");
});

// ── Início ───────────────────────────────────────────────────────────────────────────

async function iniciar() {
  $("btnAbrir").onclick = aoAbrir;
  $("btnSalvar").onclick = salvarPacote;
  $("btnRelatorio").onclick = abrirRelatorio;
  $("btnImprimir").onclick = () => $("quadroB").contentWindow.print();
  $("btnFecharB").onclick = () => $("dialogoB").close();
  $("btnFecharAjuda").onclick = () => $("dialogoAjuda").close();
  $("btnFecharFad").onclick = () => $("dialogoFad").close();
  $("btnVerFad").onclick = () => verNoFad("");
  $("btnIncluir").onclick = abrirNovoItem;
  $("busca").oninput = desenharItens;
  $("filtro").onchange = desenharItens;
  // A ordem escolhida fica neste navegador.
  const ordemGuardada = localStorage.getItem("fadconta-docente-ordem");
  if (ordemGuardada && [...$("ordem").options].some((o) => o.value === ordemGuardada)) $("ordem").value = ordemGuardada;
  $("ordem").onchange = () => {
    localStorage.setItem("fadconta-docente-ordem", $("ordem").value);
    desenharItens();
  };
  $("btnFechar").onclick = () => {
    if (!confirm("Fechar este FAD? O trabalho continua guardado neste navegador.")) return;
    location.reload();
  };
  ligarFormulariosDeDados();
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("service worker", e));
  }
  try {
    const s = await carregarPython();
    for (const id of ["arqFad", "arqPacote", "btnAbrir"]) $(id).disabled = false;
    status(`Pronto (Python carregado em ${s} s).`);
    await verificarGuardado();
  } catch (e) {
    status(`Não consegui carregar o Python: ${e.message}`, true);
    console.error(e);
  }
}

iniciar();
