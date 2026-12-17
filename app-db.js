// Login, papéis, carregamento e gravação dos dados no Supabase.
// O app de produção (script #app) continua o mesmo: este arquivo entrega a ele
// o estado salvo, quem entrou (window.__IMB) e as funções de salvar e download.
(() => {
  const $ = (id) => document.getElementById(id);
  const cfg = window.APP_CONFIG || {};
  const boot = $('boot');
  const show = (id) => { for (const el of boot.querySelectorAll('[data-step]')) el.hidden = el.dataset.step !== id; boot.hidden = false; boot.dataset.step = id; };
  // Tela de entrada: começa só com a marca; tocar na logo abre (ou fecha) as opções de login.
  const abrirLogin = (abre) => {
    boot.classList.toggle('fechado', !abre);
    const lg = $('bLogo'); if (lg) lg.setAttribute('aria-expanded', abre ? 'true' : 'false');
  };
  $('bLogo').addEventListener('click', () => { if (boot.dataset.step === 'login') abrirLogin(boot.classList.contains('fechado')); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && boot.dataset.step === 'login' && !boot.hidden && !boot.classList.contains('fechado')) abrirLogin(false); });
  const say = (t, err, el) => { const m = el || $('bMsg'); m.textContent = t || ''; m.className = 'bmsg' + (err ? ' err' : ''); };
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lsG = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsS = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  if (!cfg.SUPABASE_URL || /COLE_AQUI/.test(cfg.SUPABASE_URL) || !window.supabase) { show('cfg'); return; }
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  window.__sb = sb;
  let loadedAt = null, me = null, started = false;

  const PIN_PREFIX = 'imb-pin-';
  const MAQ0 = { secc1: 'Seccionadora 1', secc2: 'Seccionadora 2', cnc: 'CNC 1', cnc2: 'CNC 2' };
  // máquinas vêm do cadastro do app (window.__imbMaqs); sem ele, as de sempre
  const maqLista = () => (window.__imbMaqs ? window.__imbMaqs() : Object.entries(MAQ0).map(([id, nome]) => ({ id, nome, tipo: /secc/.test(id) ? 'corte' : 'cnc', ativa: true })));
  const maqNome = (id) => (maqLista().find((m) => m.id === id) || {}).nome || MAQ0[id] || id;
  const PAPEIS = {
    gestor: { nome: 'Gestor', desc: 'Tudo, inclusive usuários', destino: 'Painel completo do setor' },
    supervisor: { nome: 'Supervisor', desc: 'Lança, não exclui', destino: 'Painel do setor (sem configurações)' },
    operador: { nome: 'Operador', desc: 'Só a tela da máquina', destino: 'Tela da máquina do computador onde entrar' },
    tv: { nome: 'TV', desc: 'Só exibe o Modo TV', destino: 'Modo TV, em tela cheia' },
    recebimento: { nome: 'Recebimento', desc: 'Lança as notas de entrada', destino: 'Entrada de notas e consulta do estoque' },
  };
  const papelDe = (p) => (p === 'editor' ? 'gestor' : p === 'leitor' ? 'tv' : p);

  const ARR = ['ordens', 'baixas', 'ocorrencias', 'entradas', 'estoque', 'materiais', 'saidas_mat', 'compras', 'notas', 'notas_depara'];
  const norm = (d) => { const st = Object.assign({}, d || {}); for (const k of ARR) if (!Array.isArray(st[k])) st[k] = []; return st; };
  const ids = (a) => new Set((a || []).map((x) => x && x.id));
  const recarregar = () => setTimeout(() => location.reload(), 600);

  // Operador: não grava o estado inteiro. Manda só o que mudou em baixas e ocorrências.
  async function salvarOperador(mut) {
    const { data: row, error: e1 } = await sb.from('app_state').select('data').eq('id', 1).single();
    if (e1) throw Object.assign(new Error(e1.message), { code: 'net' });
    const antes = norm(row.data), st = JSON.parse(JSON.stringify(antes));
    mut(st);
    const add = [], del = [], upd = [];
    for (const col of ['baixas', 'ocorrencias']) {
      const a = new Map(antes[col].map((x) => [x.id, x]));
      const b = ids(st[col]);
      for (const x of st[col]) { if (!a.has(x.id)) add.push(Object.assign({ _col: col }, x)); else if (JSON.stringify(a.get(x.id)) !== JSON.stringify(x)) upd.push(Object.assign({ _col: col }, x)); }
      for (const id of a.keys()) if (!b.has(id)) { if (col === 'baixas') del.push(id); }
    }
    const { data, error } = await sb.rpc('operador_lancar', { p_add: add, p_del: del, p_upd: upd });
    if (error) throw Object.assign(new Error(error.message), { code: /permiss|liberad/i.test(error.message) ? 'not_writer' : 'net' });
    loadedAt = data; recarregar(); return {};
  }

  // Recebimento: só acrescenta notas, entradas de chapa e de pacotes prontos, materiais novos e nomes da nota;
  // e completa número/fornecedor/observação das notas. O resto do estado não muda por ele.
  async function salvarRecebimento(mut) {
    const { data: row, error: e1 } = await sb.from('app_state').select('data').eq('id', 1).single();
    if (e1) throw Object.assign(new Error(e1.message), { code: 'net' });
    const antes = norm(row.data), st = JSON.parse(JSON.stringify(antes));
    mut(st);
    const add = [], upd = [];
    for (const col of ['notas', 'entradas', 'estoque', 'materiais', 'notas_depara']) {
      const a = new Map((antes[col] || []).map((x) => [x && x.id, x]));
      for (const x of st[col] || []) { if (!x) continue; if (!a.has(x.id)) add.push(Object.assign({ _col: col }, x)); else if (col === 'notas' && JSON.stringify(a.get(x.id)) !== JSON.stringify(x)) upd.push({ _col: 'notas', id: x.id, nf: x.nf || '', fornecedor: x.fornecedor || '', obs: x.obs || '' }); }
    }
    if (!add.length && !upd.length) return {};
    const { data, error } = await sb.rpc('notas_lancar', { p_add: add, p_upd: upd });
    if (error) throw Object.assign(new Error(error.message), { code: /permiss/i.test(error.message) ? 'not_writer' : 'net' });
    loadedAt = data; recarregar(); return {};
  }

  // Relógio do aparelho: se estiver errado, as baixas caem no dia errado. Compara com a hora do servidor.
  let relogio = null;
  async function conferirRelogio() {
    try {
      const r = await fetch('./config.js?t=' + Date.now(), { method: 'HEAD', cache: 'no-store' });
      const h = r.headers.get('date'); if (!h) return;
      const srv = new Date(h).getTime(); if (!srv) return;
      const diff = Date.now() - srv;
      relogio = Math.abs(diff) > 5 * 60000 ? { diff, srv } : null;
      avisoRelogio();
    } catch (e) { /* sem internet: não dá para conferir */ }
  }
  function avisoRelogio() {
    let el = document.getElementById('avisoRelogio');
    if (!relogio) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.id = 'avisoRelogio'; el.setAttribute('role', 'alert'); document.body.append(el); }
    const f = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    el.innerHTML = '<b>O relógio deste computador está errado.</b> <span></span>';
    el.querySelector('span').textContent = 'Aqui mostra ' + f(Date.now()) + ', o certo é ' + f(Date.now() - relogio.diff) + '. Acerte a data, a hora e o fuso horário do Windows. Até lá não dá para lançar.';
  }

  async function salvar(mut) {
    if (relogio) throw Object.assign(new Error('relogio'), { code: 'relogio' });
    if (me.papel === 'operador') return salvarOperador(mut);
    if (me.papel === 'recebimento') return salvarRecebimento(mut);
    for (let t = 0; t < 4; t++) {
      const { data: row, error: e1 } = await sb.from('app_state').select('data, updated_at').eq('id', 1).single();
      if (e1) throw Object.assign(new Error(e1.message), { code: 'net' });
      const antes = norm(row.data), st = JSON.parse(JSON.stringify(antes));
      mut(st);
      if (me.papel === 'supervisor') {
        for (const k of ARR) { const b = ids(st[k]); for (const x of antes[k]) if (x && !b.has(x.id)) throw Object.assign(new Error('sup_del'), { code: 'sup_del' }); }
      }
      const agora = new Date().toISOString();
      st.atualizado = agora;
      const { data: up, error: e2 } = await sb.from('app_state').update({ data: st, updated_at: agora }).eq('id', 1).eq('updated_at', row.updated_at).select('updated_at');
      if (e2) throw Object.assign(new Error(e2.message), { code: /permission|policy|denied/i.test(e2.message) ? 'not_writer' : 'net' });
      if (up && up.length) { loadedAt = agora; recarregar(); return {}; }
      // outra pessoa salvou no mesmo instante: lê de novo e aplica outra vez
    }
    throw Object.assign(new Error('conflict'), { code: 'conflict' });
  }

  function baixar({ filename, data }) {
    const blob = new Blob([data], { type: /\.pdf$/i.test(filename) ? 'application/pdf' : 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return Promise.resolve({ status: 'saved' });
  }

  window.claude = {
    use: async (n) => {
      if (n === 'artifact') return { save: salvar, publish: () => Promise.reject(Object.assign(new Error('use save'), { code: 'net' })) };
      if (n === 'user') return { canEdit: async () => ['gestor', 'supervisor', 'operador'].includes(me && me.papel) };
      if (n === 'downloads') return { save: baixar };
      return null;
    },
  };
  const sair = async () => { await sb.auth.signOut(); location.replace(location.pathname); };
  window.__imbSair = sair;

  async function iniciar(user) {
    const email = ((user && user.email) || '').toLowerCase();
    show('load'); say('');
    const { data: m, error: e0 } = await sb.from('membros').select('papel, nome, maquinas, ativo').eq('email', email).maybeSingle();
    if (e0) { show('erro'); $('bErr').textContent = 'Erro ao ler a equipe (' + email + '): ' + e0.message; return; }
    if (!m || m.ativo === false) { show('negado'); $('bEmail').textContent = m && m.nome ? m.nome : email; return; }
    me = { email, nome: m.nome || email, papel: papelDe(m.papel), maquinas: Array.isArray(m.maquinas) ? m.maquinas : [] };
    window.__IMB = { papel: me.papel, nome: me.nome, maquinas: me.maquinas };
    if (me.papel === 'operador') lsS('imb-login', 'op'); else lsS('imb-login', 'email');
    const { data: row, error } = await sb.from('app_state').select('data, updated_at').eq('id', 1).single();
    if (error) { show('erro'); $('bErr').textContent = error.message; return; }
    loadedAt = row.updated_at;
    $('estado').textContent = JSON.stringify(norm(row.data)).replace(/</g, '\\u003c');
    boot.hidden = true;
    if (started) return; started = true;
    if (me.papel === 'tv' && location.hash !== '#tv') history.replaceState(null, '', '#tv');
    const s = document.createElement('script'); s.textContent = $('app').textContent; document.body.append(s);
    extras();
    ouvir();
    conferirRelogio(); setInterval(conferirRelogio, 10 * 60000);
  }

  function extras() {
    const nav = document.querySelector('.nav'); if (!nav) return;
    if (me.papel === 'supervisor') { const p = nav.querySelector('a[data-go="params"]'); if (p) p.hidden = true; }
    if (me.papel === 'recebimento') { for (const a of nav.querySelectorAll('a[data-go]')) a.hidden = !['notas', 'estoque'].includes(a.dataset.go); for (const h of nav.querySelectorAll('h3')) h.hidden = true; }
    if (me.papel === 'gestor') {
      const a = document.createElement('a'); a.href = '#usuarios'; a.id = 'navUsuarios';
      a.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/></svg>Usuários';
      a.addEventListener('click', (ev) => { ev.preventDefault(); abrirUsuarios(); });
      nav.append(a);
      let ab = null; try { ab = sessionStorage.getItem('imb-abrir'); sessionStorage.removeItem('imb-abrir'); } catch (e) {}
      if (ab === 'maq') setTimeout(() => abrirUsuarios('maq'), 300);
    }
    const box = document.createElement('div'); box.className = 'conta';
    const who = document.createElement('span'); who.textContent = `${me.nome} · ${PAPEIS[me.papel] ? PAPEIS[me.papel].nome : me.papel}`;
    const out = document.createElement('button'); out.type = 'button'; out.textContent = 'Sair'; out.onclick = sair;
    box.append(who, out); nav.after(box);
  }

  function ouvir() {
    const aviso = document.createElement('button'); aviso.type = 'button'; aviso.className = 'novo'; aviso.hidden = true;
    aviso.textContent = 'Há lançamentos novos · tocar para atualizar'; aviso.onclick = () => location.reload();
    document.body.append(aviso);
    const ocupado = () => !!document.querySelector('dialog[open]') || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
    const mesmo = (a, b) => a && b && new Date(a).getTime() === new Date(b).getTime();
    const checar = (novo) => { if (!novo || mesmo(novo, loadedAt)) return; if (ocupado()) aviso.hidden = false; else location.reload(); };
    sb.channel('estado').on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'app_state' }, (p) => checar(p.new && p.new.updated_at)).subscribe();
    // reserva: confere a cada 60 s e ao voltar para o app
    const poll = async () => { const { data } = await sb.from('app_state').select('updated_at').eq('id', 1).single(); if (data) checar(data.updated_at); };
    setInterval(poll, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  }

  // ===== Usuários (só gestor)
  const slug = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '').slice(0, 30) || 'operador';
  const X_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const iniciais = (n) => String(n || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const maqTxt = (u) => (u.maquinas.length ? u.maquinas.map(maqNome).join(', ') : 'Todas as máquinas');
  let users = [], atual = null, filtro = 'todos';
  function mkDialog(id, cls, html) {
    let d = $(id); if (d) return d;
    d = document.createElement('dialog'); d.id = id; d.className = cls; d.innerHTML = html;
    document.body.append(d);
    for (const b of d.querySelectorAll('[data-fechar]')) b.onclick = () => d.close();
    return d;
  }
  async function abrirUsuarios(aba0) {
    const d = mkDialog('dUsr', 'sheet wide usr', `<div class="mi"><div class="sheet-h"><div><h2 id="uTitL">Usuários</h2><p class="hint" id="uRes"></p></div>
      <div class="usr-hb"><button type="button" class="btn" id="uNovo"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span id="uNovoT">Novo usuário</span></button>
      <button type="button" class="xbtn" data-fechar aria-label="Fechar">${X_SVG}</button></div></div>
      <div class="usr-tabs" role="tablist" aria-label="Cadastro"><button type="button" role="tab" data-t="usr" aria-selected="true">Usuários</button><button type="button" role="tab" data-t="maq" aria-selected="false">Máquinas</button></div>
      <div id="uPanUsr"><div class="usr-fil" role="group" aria-label="Filtrar por papel" id="uFil"></div>
      <p class="msg" id="uMsgL" role="status"></p>
      <div class="cracha-g" id="uCards"></div></div>
      <div id="uPanMaq" hidden><p class="msg" id="mqMsgL" role="status"></p><div class="maq-g" id="mqCards"></div></div></div>`);
    for (const b of d.querySelectorAll('.usr-tabs button')) b.onclick = () => aba(b.dataset.t);
    $('uNovo').onclick = () => (abaAtual === 'maq' ? abrirMaqForm(null) : abrirForm(null));
    d.showModal();
    aba(aba0 || 'usr');
    await listar();
  }
  let abaAtual = 'usr';
  function aba(t) {
    abaAtual = t;
    for (const b of document.querySelectorAll('#dUsr .usr-tabs button')) b.setAttribute('aria-selected', String(b.dataset.t === t));
    $('uPanUsr').hidden = t !== 'usr'; $('uPanMaq').hidden = t !== 'maq';
    $('uTitL').textContent = t === 'maq' ? 'Máquinas' : 'Usuários';
    $('uNovoT').textContent = t === 'maq' ? 'Nova máquina' : 'Novo usuário';
    if (t === 'maq') desenharMaqs(); else if (users.length) desenhar();
  }

  // ===== Máquinas (só gestor): nome, tipo, meta por dia e situação. Fica em cfg.maquinas.
  const hojeISO = () => { const t = new Date(), p = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`; };
  const TIPOM = { corte: { nome: 'Seccionadora', un: 'lotes/dia', desc: 'Corte de chapas' }, cnc: { nome: 'CNC', un: 'pacotes/dia', desc: 'Usinagem' }, manual: { nome: 'Manual', un: '', desc: 'Usinagem sob demanda, sem meta' } };
  const ddm = (s) => (s ? s.split('-').reverse().join('/') : '');
  const maqOnHoje = (m) => { const d = hojeISO(); if (m.removida && d >= m.removida) return false; return m.desde && d < m.desde ? !m.ativa : m.ativa; };
  const maqSit = (m) => (m.removida ? ['off', `Desativada em ${ddm(m.removida)}`] : m.tipo === 'manual' ? ['dem', 'Sob demanda'] : !maqOnHoje(m) ? ['man', 'Em manutenção' + (m.desde ? ` desde ${ddm(m.desde)}` : '')] : !(m.meta > 0) ? ['dem', 'Ativa · sem meta'] : maqOnHoje(m) ? ['on', 'Ativa'] : ['man', 'Em manutenção' + (m.desde ? ` desde ${ddm(m.desde)}` : '')]);
  let mAtual = null;
  function desenharMaqs() {
    const l = maqLista(), viv = l.filter((m) => !m.removida);
    $('uRes').textContent = `${viv.filter((m) => m.tipo === 'corte').length} seccionadoras · ${viv.filter((m) => m.tipo === 'cnc').length} CNCs${viv.some((m) => m.tipo === 'manual') ? ' · manual' : ''}`;
    const ord = { corte: 0, cnc: 1, manual: 2 };
    const lista = [...l].sort((a, b) => (!!a.removida - !!b.removida) || ord[a.tipo] - ord[b.tipo]);
    $('mqCards').innerHTML = lista.map((m) => { const [sc, st] = maqSit(m), T = TIPOM[m.tipo] || TIPOM.corte;
      return `<button type="button" class="maq-c mq-${m.tipo}${m.removida ? ' off' : ''}" data-id="${esc(m.id)}" aria-label="${esc(m.nome)}, ${esc(T.nome)}, ${esc(st)}">
        <span class="mq-ic" aria-hidden="true">${m.tipo === 'corte' ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3"/></svg>' : m.tipo === 'cnc' ? '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 8v5M9 20h6M12 16v4"/></svg>' : '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 4l6 6-9 9H5v-6z"/></svg>'}</span>
        <b class="mq-n">${esc(m.nome)}</b><span class="mq-t">${esc(T.nome)} · ${esc(T.desc)}</span>
        <span class="mq-m">${m.tipo === 'manual' || !(m.meta > 0) ? 'Sem meta · só acompanha' : `Meta <b>${String(m.meta).replace('.', ',')}</b> ${T.un}`}</span>
        <span class="mq-s ${sc}">${esc(st)}</span></button>`; }).join('');
    for (const b of $('mqCards').querySelectorAll('.maq-c')) b.onclick = () => abrirMaqForm(maqLista().find((m) => m.id === b.dataset.id));
  }
  function abrirMaqForm(m) {
    const d = mkDialog('dMaqE', 'sheet usr-form', `<form id="mqForm" novalidate><div class="sheet-h"><div><h2 id="mqTit">Nova máquina</h2><p class="hint" id="mqSub"></p></div><button type="button" class="xbtn" data-fechar aria-label="Fechar">${X_SVG}</button></div>
        <label class="f">Nome<input id="mqNome" maxlength="30" required autocomplete="off" placeholder="Ex.: CNC 3"></label>
        <fieldset><legend>Tipo</legend><div class="usr-pp" id="mqTipo">${Object.entries(TIPOM).map(([k, t]) => `<label><input type="radio" name="mqTipo" value="${k}"><span><b>${t.nome}</b><small>${t.desc}</small></span></label>`).join('')}</div><span class="hint" id="mqTipoH"></span></fieldset>
        <fieldset id="mqMetaF"><legend>Meta</legend><div class="usr-pp two" id="mqTem"><label><input type="radio" name="mqTem" value="1"><span><b>Com meta por dia</b><small>Entra nas metas, na TV e na previsão</small></span></label><label><input type="radio" name="mqTem" value="0"><span><b>Sem meta</b><small>Só acompanha o que foi feito</small></span></label></div>
          <label class="f" id="mqMetaL">Meta por dia <span id="mqUn"></span><input id="mqMeta" type="number" min="0.1" step="any" inputmode="decimal"></label></fieldset>
        <fieldset id="mqSitF"><legend>Situação</legend><div class="usr-pp two" id="mqSit"><label><input type="radio" name="mqSit" value="1"><span><b>Ativa</b><small>Entra nas metas e na previsão</small></span></label><label><input type="radio" name="mqSit" value="0"><span><b>Em manutenção</b><small>Fica fora das metas e da previsão</small></span></label></div>
          <label class="f" id="mqDesdeL">Desde<input id="mqDesde" type="date"></label></fieldset>
        <p class="msg" id="mqMsg" role="status"></p>
        <div class="ficha-ft"><button type="button" class="btn-ghost" id="mqDel"></button><button type="button" class="btn-ghost" data-fechar>Cancelar</button><button class="btn" type="submit" id="mqBtn">Salvar máquina</button></div></form>`);
    if (!d.dataset.ok) {
      d.dataset.ok = '1';
      $('mqTipo').addEventListener('change', maqUi); $('mqSit').addEventListener('change', maqUi); $('mqTem').addEventListener('change', maqUi);
      $('mqForm').addEventListener('submit', salvarMaq);
    }
    mAtual = m; say('', false, $('mqMsg'));
    $('mqTit').textContent = m ? 'Editar máquina' : 'Nova máquina';
    $('mqSub').textContent = m ? m.nome : 'Ela aparece na tela do operador, nas metas, na TV e nos relatórios.';
    $('mqNome').value = m ? m.nome : '';
    for (const r of $('mqTipo').querySelectorAll('input')) { r.checked = r.value === (m ? m.tipo : 'cnc'); r.disabled = !!m; }
    $('mqTipoH').textContent = m ? 'O tipo não muda depois de criada, para não misturar o histórico de lotes e pacotes.' : '';
    $('mqMeta').value = m && m.meta > 0 ? m.meta : '';
    for (const r of $('mqTem').querySelectorAll('input')) r.checked = r.value === (m && !(m.meta > 0) ? '0' : '1');
    const on = m ? maqOnHoje(m) : true;
    for (const r of $('mqSit').querySelectorAll('input')) r.checked = r.value === (on ? '1' : '0');
    $('mqDesde').value = m && m.desde ? m.desde : hojeISO();
    $('mqDel').hidden = !m; if (m) { $('mqDel').textContent = m.removida ? 'Reativar máquina' : 'Desativar máquina'; $('mqDel').classList.toggle('danger', !m.removida); $('mqDel').onclick = alternarMaq; }
    $('mqBtn').disabled = false; maqUi();
    d.showModal(); if (!m) $('mqNome').focus();
  }
  function maqUi() {
    const t = (document.querySelector('#mqTipo input:checked') || {}).value || 'cnc';
    const tem = ((document.querySelector('#mqTem input:checked') || {}).value || '1') === '1';
    $('mqMetaF').hidden = t === 'manual'; $('mqMetaL').hidden = !tem; $('mqSitF').hidden = t === 'manual';
    $('mqUn').textContent = t === 'corte' ? '(lotes por dia, quando o pedido não tem meta)' : '(pacotes por dia)';
    const on = ((document.querySelector('#mqSit input:checked') || {}).value || '1') === '1';
    const mudou = !mAtual || on !== maqOnHoje(mAtual);
    $('mqDesdeL').hidden = (!mAtual && on) || (!mudou && !(mAtual && mAtual.desde));
    $('mqDesdeL').firstChild.textContent = on ? 'Ativa desde' : 'Em manutenção desde';
    if (mudou && mAtual && $('mqDesde').value === (mAtual.desde || '')) $('mqDesde').value = hojeISO();
  }
  const syncLegado = (cfg, l) => {
    const sc = l.filter((m) => !m.removida && m.tipo === 'corte' && m.ativa && m.meta > 0);
    const c = Object.assign({}, cfg || {}, { maquinas: l });
    if (sc.length) { c.seccionadoras = sc.length; c.lotes_dia_seccionadora = sc.reduce((a, m) => a + m.meta, 0) / sc.length; }
    return c;
  };
  async function gravarMaqs(muda, okTxt, msgEl) {
    try {
      await salvar((st) => { const base = (st.cfg && Array.isArray(st.cfg.maquinas) && st.cfg.maquinas.length) ? st.cfg.maquinas : maqLista(); const l = base.map((x) => Object.assign({}, x)); muda(l); st.cfg = syncLegado(st.cfg, l); });
      try { sessionStorage.setItem('imb-abrir', 'maq'); } catch (e) {}
      say(okTxt + ' Atualizando…', false, msgEl); return true;
    } catch (e) { say(e && e.code === 'conflict' ? 'Outra pessoa salvou ao mesmo tempo. Tente de novo.' : 'Não foi possível salvar: ' + ((e && e.message) || 'erro'), true, msgEl); return false; }
  }
  async function salvarMaq(ev) {
    ev.preventDefault();
    const nome = $('mqNome').value.trim().replace(/\s+/g, ' ');
    const tipo = mAtual ? mAtual.tipo : (document.querySelector('#mqTipo input:checked') || {}).value;
    const tem = ((document.querySelector('#mqTem input:checked') || {}).value || '1') === '1';
    const meta = tem ? Number(String($('mqMeta').value).replace(',', '.')) : 0;
    const on = ((document.querySelector('#mqSit input:checked') || {}).value || '1') === '1';
    const desde = $('mqDesde').value || hojeISO();
    if (!nome) { say('Dê um nome para a máquina.', true, $('mqMsg')); $('mqNome').focus(); return; }
    if (!TIPOM[tipo]) { say('Escolha o tipo da máquina.', true, $('mqMsg')); return; }
    if (tipo !== 'manual' && tem && !(meta > 0)) { say('Informe a meta por dia (maior que zero) ou marque "Sem meta".', true, $('mqMsg')); $('mqMeta').focus(); return; }
    if (maqLista().some((x) => !x.removida && x.id !== (mAtual && mAtual.id) && x.nome.toLowerCase() === nome.toLowerCase())) { say('Já existe uma máquina com esse nome.', true, $('mqMsg')); return; }
    $('mqBtn').disabled = true;
    const id = mAtual ? mAtual.id : 'm' + Date.now().toString(36);
    const ok = await gravarMaqs((l) => {
      let x = l.find((q) => q.id === id);
      if (!x) { x = { id, tipo, criada: hojeISO(), ativa: true }; l.push(x); }
      x.nome = nome; x.meta = tipo === 'manual' ? 0 : meta;
      if (tipo !== 'manual') { const antes = mAtual ? maqOnHoje(mAtual) : null; if (antes === null) { x.ativa = on; x.desde = on ? null : desde; } else if (antes !== on) { x.ativa = on; x.desde = desde; } }
    }, mAtual ? 'Máquina salva.' : `${nome} cadastrada.`, $('mqMsg'));
    if (!ok) $('mqBtn').disabled = false;
  }
  async function alternarMaq() {
    const m = mAtual; if (!m) return;
    if (!m.removida && !confirm(`Desativar ${m.nome}? Ela some da tela do operador, das metas e da TV. O histórico de baixas continua nos relatórios.`)) return;
    $('mqDel').disabled = true;
    const ok = await gravarMaqs((l) => { const x = l.find((q) => q.id === m.id); if (x) x.removida = m.removida ? null : hojeISO(); }, m.removida ? `${m.nome} reativada.` : `${m.nome} desativada.`, $('mqMsg'));
    if (!ok) $('mqDel').disabled = false;
  }
  async function listar() {
    const { data, error } = await sb.from('membros').select('email, nome, papel, maquinas, ativo').order('nome');
    if (error) { say('Não foi possível carregar os usuários: ' + error.message, true, $('uMsgL')); return; }
    users = (data || []).map((u) => Object.assign({}, u, { papel: papelDe(u.papel), maquinas: u.maquinas || [], ativo: u.ativo !== false }));
    if (abaAtual === 'usr') desenhar();
  }
  function desenhar() {
    $('uRes').textContent = `${users.filter((u) => u.ativo).length} ativos · ${users.filter((u) => u.ativo && u.papel === 'operador').length} operadores`;
    const fil = [['todos', 'Todos'], ['gestor', 'Gestores'], ['supervisor', 'Supervisores'], ['operador', 'Operadores'], ['recebimento', 'Recebimento'], ['tv', 'TV']];
    $('uFil').innerHTML = fil.map(([k, n]) => { const c = k === 'todos' ? users.length : users.filter((u) => u.papel === k).length; return `<button type="button" data-f="${k}" aria-pressed="${filtro === k}">${n} <span>${c}</span></button>`; }).join('');
    for (const b of $('uFil').querySelectorAll('button')) b.onclick = () => { filtro = b.dataset.f; desenhar(); };
    const lista = users.filter((u) => filtro === 'todos' || u.papel === filtro).sort((a, b) => (b.ativo - a.ativo) || (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
    $('uCards').innerHTML = lista.length ? lista.map((u) => `<button type="button" class="cracha cr-${u.papel}${u.ativo ? '' : ' off'}" data-e="${esc(u.email)}" aria-label="${esc(u.nome || u.email)}, ${esc((PAPEIS[u.papel] || {}).nome || u.papel)}${u.ativo ? '' : ', desativado'}">
        <span class="cr-top"><i class="cr-furo"></i><small>Industrial Madeiras do Brasil</small></span>
        <span class="cr-av">${esc(iniciais(u.nome || u.email))}</span>
        <b class="cr-nome">${esc(u.nome || u.email)}</b>
        <span class="cr-papel">${esc((PAPEIS[u.papel] || {}).nome || u.papel)}</span>
        <span class="cr-info">${u.papel === 'operador' ? esc(maqTxt(u)) : esc(u.email)}</span>
        ${u.ativo ? '' : '<span class="cr-off">Desativado</span>'}${u.email === me.email ? '<span class="cr-voce">Você</span>' : ''}
      </button>`).join('') : '<p class="hint">Nenhum usuário nesse filtro.</p>';
    for (const b of $('uCards').querySelectorAll('.cracha')) b.onclick = () => abrirFicha(users.find((x) => x.email === b.dataset.e));
  }
  function abrirFicha(u) {
    if (!u) return; atual = u;
    const d = mkDialog('dUsrF', 'sheet usr-ficha', `<div class="mi"><div class="sheet-h"><div></div><button type="button" class="xbtn" data-fechar aria-label="Fechar">${X_SVG}</button></div>
      <div id="fCracha"></div><dl class="ficha-dl" id="fDl"></dl><p class="msg" id="fMsg" role="status"></p>
      <div class="ficha-ft"><button type="button" class="btn-ghost" id="fAtv"></button><button type="button" class="btn" id="fEdit">Editar</button></div></div>`);
    const P = PAPEIS[u.papel] || { nome: u.papel, destino: '—' };
    $('fCracha').innerHTML = `<div class="cracha big cr-${u.papel}${u.ativo ? '' : ' off'}"><span class="cr-top"><i class="cr-furo"></i><small>Industrial Madeiras do Brasil</small></span>
      <span class="cr-av">${esc(iniciais(u.nome || u.email))}</span><b class="cr-nome">${esc(u.nome || u.email)}</b><span class="cr-papel">${esc(P.nome)}</span></div>`;
    const linhas = [['Papel', `${P.nome} · ${P.desc || ''}`], ['Entra com', u.papel === 'operador' ? 'Nome e PIN de 4 números' : `E-mail e senha · ${u.email}`]];
    if (u.papel === 'operador') linhas.push(['Pode operar', maqTxt(u)]);
    linhas.push(['Ao entrar, vai para', P.destino], ['Situação', u.ativo ? 'Ativo' : 'Desativado — não consegue entrar']);
    $('fDl').innerHTML = linhas.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
    say('', false, $('fMsg'));
    $('fAtv').hidden = u.email === me.email; $('fAtv').textContent = u.ativo ? 'Desativar' : 'Reativar'; $('fAtv').classList.toggle('danger', u.ativo);
    $('fAtv').onclick = alternarAtivo;
    $('fEdit').onclick = () => { d.close(); abrirForm(u); };
    if (!d.open) d.showModal();
  }
  const mm = (k) => document.querySelector(`#uPapel input[value="${k}"]`);
  function papelUi() {
    const p = (document.querySelector('#uPapel input:checked') || {}).value || 'operador';
    $('uOp').hidden = p !== 'operador'; $('uEm').hidden = p === 'operador';
    $('uDest').textContent = PAPEIS[p].destino;
  }
  function abrirForm(u) {
    const d = mkDialog('dUsrE', 'sheet usr-form', `<form id="uForm" novalidate><div class="sheet-h"><div><h2 id="uTit">Novo usuário</h2><p class="hint" id="uSub"></p></div><button type="button" class="xbtn" data-fechar aria-label="Fechar">${X_SVG}</button></div>
        <label class="f">Nome<input id="uNome" maxlength="60" required autocomplete="off"></label>
        <fieldset><legend>Papel</legend><div class="usr-pp" id="uPapel"></div></fieldset>
        <div id="uOp" class="usr-sec"><label class="f">PIN de 4 números<input id="uPin" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off"><span class="hint" id="uPinH"></span></label>
          <fieldset><legend>Pode operar</legend><div class="usr-mq" id="uMaq"></div><span class="hint">Sem nenhuma marcada, ele pode escolher qualquer máquina.</span></fieldset></div>
        <div id="uEm" class="usr-sec"><label class="f">E-mail<input id="uEmail" type="email" autocomplete="off"></label>
          <label class="f">Senha <span id="uSenhaL">inicial</span><input id="uSenha" type="text" autocomplete="off" minlength="6"><span class="hint" id="uSenhaH"></span></label></div>
        <div class="usr-dest"><span>Ao entrar, vai direto para</span><b id="uDest"></b></div>
        <p class="msg" id="uMsg" role="status"></p>
        <div class="ficha-ft"><button type="button" class="btn-ghost" data-fechar>Cancelar</button><button class="btn" type="submit" id="uBtn">Salvar usuário</button></div></form>`);
    if (!$('uPapel').children.length) {
      $('uPapel').innerHTML = Object.entries(PAPEIS).map(([k, p]) => `<label><input type="radio" name="uPapel" value="${k}"><span><b>${p.nome}</b><small>${p.desc}</small></span></label>`).join('');
      $('uPapel').addEventListener('change', papelUi);
      $('uForm').addEventListener('submit', salvarUsuario);
    }
    atual = u; say('', false, $('uMsg'));
    $('uTit').textContent = u ? 'Editar usuário' : 'Novo usuário';
    $('uSub').textContent = u ? (u.nome || u.email) : 'Cadastre quem vai usar o sistema.';
    $('uNome').value = u ? (u.nome || '') : '';
    (mm(u ? u.papel : 'operador') || mm('operador')).checked = true;
    $('uPin').value = ''; $('uPinH').textContent = u ? 'Deixe em branco para manter o PIN atual.' : 'O operador digita no computador da máquina para entrar.';
    $('uMaq').innerHTML = maqLista().filter((m) => !m.removida && m.tipo !== 'manual').map((m) => `<label><input type="checkbox" value="${esc(m.id)}"><span>${esc(m.nome)}</span></label>`).join('');
    for (const c of $('uMaq').querySelectorAll('input')) c.checked = !!(u && u.maquinas.includes(c.value));
    $('uEmail').value = u && u.papel !== 'operador' ? u.email : ''; $('uEmail').disabled = !!u;
    $('uSenha').value = ''; $('uSenhaL').textContent = u ? 'nova (opcional)' : 'inicial'; $('uSenhaH').textContent = u ? 'Deixe em branco para manter a senha atual.' : 'Mínimo 6 caracteres.';
    papelUi(); $('uBtn').disabled = false;
    d.showModal(); $('uNome').focus();
  }
  async function salvarUsuario(ev) {
    ev.preventDefault();
    const m = $('uMsg');
    const nome = $('uNome').value.trim(), papel = (document.querySelector('#uPapel input:checked') || {}).value;
    const maqs = [...$('uMaq').querySelectorAll('input:checked')].map((c) => c.value);
    if (!nome) { say('Digite o nome.', true, m); $('uNome').focus(); return; }
    if (users.some((u) => u !== atual && (u.nome || '').toLowerCase() === nome.toLowerCase())) { say('Já existe um usuário com esse nome.', true, m); return; }
    let email = atual ? atual.email : '', senha = null;
    if (papel === 'operador') {
      const pin = $('uPin').value.trim();
      if (pin || !atual || atual.papel !== 'operador') { if (!/^\d{4}$/.test(pin)) { say('O PIN precisa ter 4 números.', true, m); $('uPin').focus(); return; } senha = PIN_PREFIX + pin; }
      if (!atual) email = `${slug(nome)}.${Math.random().toString(36).slice(2, 6)}@operador.imb.app`;
    } else {
      if (!atual) { email = $('uEmail').value.trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { say('Digite um e-mail válido.', true, m); $('uEmail').focus(); return; } }
      const s = $('uSenha').value;
      if (s || !atual || (atual && atual.papel === 'operador')) { if (s.length < 6) { say('A senha precisa ter pelo menos 6 caracteres.', true, m); $('uSenha').focus(); return; } senha = s; }
    }
    if (atual && atual.email === me.email && papel !== 'gestor') { say('Você não pode tirar o seu próprio acesso de gestor.', true, m); return; }
    $('uBtn').disabled = true; say('Salvando…', false, m);
    const { error } = await sb.rpc('salvar_usuario', { p_email: email, p_nome: nome, p_papel: papel, p_maquinas: papel === 'operador' ? maqs : [], p_ativo: atual ? atual.ativo : true, p_senha: senha });
    $('uBtn').disabled = false;
    if (error) { say('Não foi possível salvar: ' + error.message, true, m); return; }
    const novo = !atual;
    $('dUsrE').close();
    await listar();
    say(novo ? `${nome} cadastrado. ${papel === 'operador' ? 'Já pode entrar com o nome e o PIN.' : 'Já pode entrar com o e-mail e a senha.'}` : `${nome} atualizado.`, false, $('uMsgL'));
    const u = users.find((x) => x.email === email); if (u && !novo) abrirFicha(u);
  }
  async function alternarAtivo() {
    if (!atual) return;
    $('fAtv').disabled = true;
    const { error } = await sb.rpc('salvar_usuario', { p_email: atual.email, p_nome: atual.nome, p_papel: atual.papel, p_maquinas: atual.maquinas, p_ativo: !atual.ativo, p_senha: null });
    $('fAtv').disabled = false;
    if (error) { say('Não foi possível alterar: ' + error.message, true, $('fMsg')); return; }
    const em = atual.email; await listar(); const u = users.find((x) => x.email === em);
    if (u) { abrirFicha(u); say(u.ativo ? 'Usuário reativado.' : 'Usuário desativado. Ele não consegue mais entrar; as baixas antigas continuam no histórico.', false, $('fMsg')); }
  }

  // ===== Login: operador (nome + PIN) ou e-mail e senha
  let opSel = null, pin = '';
  function modo(m) {
    for (const b of boot.querySelectorAll('[data-modo]')) b.setAttribute('aria-selected', String(b.dataset.modo === m));
    $('bOpBox').hidden = m !== 'op'; $('bForm').hidden = m !== 'email';
    if (m === 'op') carregarOperadores(); else $('bUser').focus();
  }
  async function carregarOperadores() {
    opSel = null; pin = ''; $('bPinBox').hidden = true; $('bOps').hidden = false;
    $('bOps').innerHTML = '<p class="bmsg">Carregando…</p>';
    const { data, error } = await sb.rpc('lista_operadores');
    if (error) { $('bOps').innerHTML = '<p class="bmsg err">Não foi possível carregar os operadores. Verifique a internet.</p>'; return; }
    if (!data || !data.length) { $('bOps').innerHTML = '<p class="bmsg">Nenhum operador cadastrado ainda. O gestor cadastra em Usuários.</p>'; return; }
    $('bOps').innerHTML = data.map((o, i) => `<button type="button" class="bop" data-i="${i}">${esc(o.nome)}</button>`).join('');
    for (const b of $('bOps').querySelectorAll('.bop')) b.onclick = () => { opSel = data[Number(b.dataset.i)]; pin = ''; $('bOpNome').textContent = opSel.nome; $('bOps').hidden = true; $('bPinBox').hidden = false; pinUi(); say('', false, $('bPinMsg')); };
  }
  function pinUi() { $('bPinDots').innerHTML = [0, 1, 2, 3].map((i) => `<i class="${i < pin.length ? 'on' : ''}"></i>`).join(''); }
  async function tecla(k) {
    if (!opSel) return;
    if (k === 'del') pin = pin.slice(0, -1); else if (k === 'volta') { carregarOperadores(); return; } else if (pin.length < 4) pin += k;
    pinUi();
    if (pin.length === 4) {
      say('Entrando…', false, $('bPinMsg'));
      const { data, error } = await sb.auth.signInWithPassword({ email: opSel.email, password: PIN_PREFIX + pin });
      if (error) { pin = ''; pinUi(); say(/invalid/i.test(error.message) ? 'PIN incorreto. Tente de novo.' : 'Não foi possível entrar. Verifique a internet.', true, $('bPinMsg')); return; }
      iniciar(data.user);
    }
  }
  for (const b of boot.querySelectorAll('[data-modo]')) b.addEventListener('click', () => modo(b.dataset.modo));
  for (const b of boot.querySelectorAll('[data-k]')) b.addEventListener('click', () => tecla(b.dataset.k));
  document.addEventListener('keydown', (ev) => { if (boot.hidden || $('bPinBox').hidden) return; if (/^\d$/.test(ev.key)) tecla(ev.key); else if (ev.key === 'Backspace') tecla('del'); });

  $('bForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const em = $('bUser').value.trim(), pw = $('bPass').value;
    if (!em || !pw) { say('Informe e-mail e senha.', true); return; }
    $('bBtn').disabled = true; say('Entrando…');
    const { data, error } = await sb.auth.signInWithPassword({ email: em, password: pw });
    $('bBtn').disabled = false;
    if (error) { say(/invalid/i.test(error.message) ? 'E-mail ou senha incorretos.' : 'Não foi possível entrar. Verifique a internet.', true); return; }
    iniciar(data.user);
  });
  $('bSair').addEventListener('click', sair);
  $('bTentar').addEventListener('click', () => location.reload());

  sb.auth.getSession().then(({ data }) => {
    if (data && data.session) iniciar(data.session.user);
    else { show('login'); modo(lsG('imb-login') === 'email' ? 'email' : 'op'); }
  });

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
