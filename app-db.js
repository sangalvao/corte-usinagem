// Login, papéis, carregamento e gravação dos dados no Supabase.
// O app de produção (script #app) continua o mesmo: este arquivo entrega a ele
// o estado salvo, quem entrou (window.__IMB) e as funções de salvar e download.
(() => {
  const $ = (id) => document.getElementById(id);
  const cfg = window.APP_CONFIG || {};
  const boot = $('boot');
  const show = (id) => { for (const el of boot.querySelectorAll('[data-step]')) el.hidden = el.dataset.step !== id; boot.hidden = false; };
  const say = (t, err, el) => { const m = el || $('bMsg'); m.textContent = t || ''; m.className = 'bmsg' + (err ? ' err' : ''); };
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lsG = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsS = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

  if (!cfg.SUPABASE_URL || /COLE_AQUI/.test(cfg.SUPABASE_URL) || !window.supabase) { show('cfg'); return; }
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  window.__sb = sb;
  let loadedAt = null, me = null, started = false;

  const PIN_PREFIX = 'imb-pin-';
  const MAQ = { secc1: 'Secc. 1', secc2: 'Secc. 2', cnc: 'CNC 1', cnc2: 'CNC 2' };
  const PAPEIS = {
    gestor: { nome: 'Gestor', desc: 'Tudo, inclusive usuários', destino: 'Painel completo do setor' },
    supervisor: { nome: 'Supervisor', desc: 'Lança, não exclui', destino: 'Painel do setor (sem configurações)' },
    operador: { nome: 'Operador', desc: 'Só a tela da máquina', destino: 'Tela da máquina do computador onde entrar' },
    tv: { nome: 'TV', desc: 'Só exibe o Modo TV', destino: 'Modo TV, em tela cheia' },
  };
  const papelDe = (p) => (p === 'editor' ? 'gestor' : p === 'leitor' ? 'tv' : p);

  const ARR = ['ordens', 'baixas', 'ocorrencias', 'entradas', 'estoque', 'materiais', 'saidas_mat'];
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

  async function salvar(mut) {
    if (me.papel === 'operador') return salvarOperador(mut);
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
  }

  function extras() {
    const nav = document.querySelector('.nav'); if (!nav) return;
    if (me.papel === 'supervisor') { const p = nav.querySelector('a[data-go="params"]'); if (p) p.hidden = true; }
    if (me.papel === 'gestor') {
      const a = document.createElement('a'); a.href = '#usuarios'; a.id = 'navUsuarios';
      a.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/></svg>Usuários';
      a.addEventListener('click', (ev) => { ev.preventDefault(); abrirUsuarios(); });
      nav.append(a);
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
  async function abrirUsuarios() {
    let d = $('dUsr');
    if (!d) {
      d = document.createElement('dialog'); d.id = 'dUsr'; d.className = 'sheet wide usr';
      d.innerHTML = `<div class="mi"><div class="sheet-h"><div><h2>Usuários</h2><p class="hint" id="uRes"></p></div><button type="button" class="xbtn" id="uX" aria-label="Fechar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
        <div class="usr-g"><div class="tbox"><table><thead><tr><th style="text-align:left">Nome</th><th style="text-align:left">Papel</th><th style="text-align:left">Entra com</th><th style="text-align:left">Máquinas</th><th style="text-align:left">Situação</th><th></th></tr></thead><tbody id="uList"></tbody></table></div>
        <form id="uForm" class="usr-f" novalidate><div class="usr-fh"><b id="uTit">Novo usuário</b><button type="button" class="btn-sec" id="uNovo">+ Novo</button></div>
          <label class="f">Nome<input id="uNome" maxlength="60" required></label>
          <fieldset><legend>Papel</legend><div class="usr-pp" id="uPapel"></div></fieldset>
          <div id="uOp"><label class="f">PIN de 4 números<input id="uPin" inputmode="numeric" maxlength="4" pattern="[0-9]{4}" autocomplete="off"><span class="hint" id="uPinH">O operador digita no computador da máquina para entrar.</span></label>
            <fieldset><legend>Pode operar</legend><div class="usr-mq" id="uMaq"></div></fieldset></div>
          <div id="uEm"><label class="f">E-mail<input id="uEmail" type="email" autocomplete="off"></label>
            <label class="f">Senha <span id="uSenhaL">inicial</span><input id="uSenha" type="text" autocomplete="off" minlength="6"><span class="hint" id="uSenhaH">Mínimo 6 caracteres.</span></label></div>
          <div class="usr-dest"><span>Ao entrar, vai direto para</span><b id="uDest"></b></div>
          <p class="msg" id="uMsg" role="status"></p>
          <div class="usr-ft"><button class="btn" type="submit" id="uBtn">Salvar usuário</button><button class="btn-sec" type="button" id="uAtv"></button></div>
        </form></div></div>`;
      document.body.append(d);
      $('uX').onclick = () => d.close();
      $('uPapel').innerHTML = Object.entries(PAPEIS).map(([k, p]) => `<label><input type="radio" name="uPapel" value="${k}"><span><b>${p.nome}</b><small>${p.desc}</small></span></label>`).join('');
      $('uMaq').innerHTML = Object.entries(MAQ).map(([k, n]) => `<label><input type="checkbox" value="${k}"><span>${n}</span></label>`).join('');
      $('uPapel').addEventListener('change', papelUi);
      $('uNovo').onclick = () => editar(null);
      $('uForm').addEventListener('submit', salvarUsuario);
      $('uAtv').onclick = alternarAtivo;
    }
    d.showModal();
    await listar();
    editar(null);
  }
  let users = [], atual = null;
  const mm = (k) => document.querySelector(`#uPapel input[value="${k}"]`);
  function papelUi() {
    const p = (document.querySelector('#uPapel input:checked') || {}).value || 'operador';
    $('uOp').hidden = p !== 'operador'; $('uEm').hidden = p === 'operador';
    $('uDest').textContent = PAPEIS[p].destino;
  }
  async function listar() {
    const { data, error } = await sb.from('membros').select('email, nome, papel, maquinas, ativo').order('nome');
    if (error) { say('Não foi possível carregar os usuários: ' + error.message, true, $('uMsg')); return; }
    users = (data || []).map((u) => Object.assign({}, u, { papel: papelDe(u.papel), maquinas: u.maquinas || [], ativo: u.ativo !== false }));
    $('uRes').textContent = `${users.filter((u) => u.ativo).length} ativos · ${users.filter((u) => u.ativo && u.papel === 'operador').length} operadores`;
    $('uList').innerHTML = users.map((u, i) => `<tr${u.ativo ? '' : ' class="off"'}><td style="text-align:left"><b>${esc(u.nome || u.email)}</b></td><td style="text-align:left"><span class="pp pp-${u.papel}">${esc((PAPEIS[u.papel] || {}).nome || u.papel)}</span></td>
      <td style="text-align:left">${u.papel === 'operador' ? 'PIN' : esc(u.email)}</td><td style="text-align:left">${u.papel === 'operador' ? esc(u.maquinas.map((m) => MAQ[m] || m).join(', ') || 'Todas') : '—'}</td>
      <td style="text-align:left">${u.ativo ? '<span class="st ok">Ativo</span>' : '<span class="st">Desativado</span>'}</td><td><button type="button" class="btn-sec" data-i="${i}">Editar</button></td></tr>`).join('');
    for (const b of $('uList').querySelectorAll('button[data-i]')) b.onclick = () => editar(users[Number(b.dataset.i)]);
  }
  function editar(u) {
    atual = u; say('', false, $('uMsg'));
    $('uTit').textContent = u ? 'Editar usuário' : 'Novo usuário';
    $('uNome').value = u ? (u.nome || '') : '';
    (mm(u ? u.papel : 'operador') || mm('operador')).checked = true;
    $('uPin').value = ''; $('uPinH').textContent = u ? 'Deixe em branco para manter o PIN atual.' : 'O operador digita no computador da máquina para entrar.';
    for (const c of $('uMaq').querySelectorAll('input')) c.checked = !!(u && u.maquinas.includes(c.value));
    $('uEmail').value = u && u.papel !== 'operador' ? u.email : ''; $('uEmail').disabled = !!u;
    $('uSenha').value = ''; $('uSenhaL').textContent = u ? 'nova (opcional)' : 'inicial'; $('uSenhaH').textContent = u ? 'Deixe em branco para manter a senha atual.' : 'Mínimo 6 caracteres.';
    $('uAtv').hidden = !u || u.email === me.email; $('uAtv').textContent = u && !u.ativo ? 'Reativar' : 'Desativar';
    papelUi(); $('uNome').focus();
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
    say(atual ? 'Usuário atualizado.' : `Usuário criado. ${papel === 'operador' ? 'Ele já pode entrar com o nome e o PIN.' : 'Ele já pode entrar com o e-mail e a senha.'}`, false, m);
    await listar();
    const u = users.find((x) => x.email === email); if (u) { atual = u; $('uTit').textContent = 'Editar usuário'; $('uEmail').disabled = true; $('uAtv').hidden = u.email === me.email; $('uAtv').textContent = u.ativo ? 'Desativar' : 'Reativar'; $('uPin').value = ''; $('uSenha').value = ''; }
  }
  async function alternarAtivo() {
    if (!atual) return;
    const { error } = await sb.rpc('salvar_usuario', { p_email: atual.email, p_nome: atual.nome, p_papel: atual.papel, p_maquinas: atual.maquinas, p_ativo: !atual.ativo, p_senha: null });
    if (error) { say('Não foi possível alterar: ' + error.message, true, $('uMsg')); return; }
    const em = atual.email; await listar(); editar(users.find((x) => x.email === em) || null);
    say(atual && atual.ativo ? 'Usuário reativado.' : 'Usuário desativado. Ele não consegue mais entrar; as baixas antigas continuam no histórico.', false, $('uMsg'));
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
