(function () {
  'use strict';

  const S = window.Shortener;
  const $ = (id) => document.getElementById(id);

  // Configuración que inyecta el generador en <body data-repo data-branch>.
  const REPO = document.body.dataset.repo;
  const BRANCH = document.body.dataset.branch;
  const BASE = new URL('./', location.href).href; // p. ej. https://tian2803.github.io/url_shortener/
  const STORAGE_KEY = 'shortener:recent';

  const form = $('shorten-form');
  const target = $('target');
  const code = $('code');
  const codeLabel = $('code-label');
  const codeHelp = $('code-help');
  const regenerate = $('regenerate');
  const submit = $('submit');
  const result = $('result');
  const shortUrl = $('short-url');
  const copyBtn = $('copy');
  const githubLink = $('github-link');
  const duration = $('duration');
  const expiresWrap = $('expires-wrap');
  const expiresAt = $('expires-at');
  const expiresNote = $('expires-note');

  const dateFmt = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short' });

  // datetime-local usa la hora local: "2026-12-13T15:00"
  function toLocalInputValue(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  duration.addEventListener('change', () => {
    const custom = duration.value === 'custom';
    expiresWrap.hidden = !custom;
    if (custom) {
      const min = new Date(Date.now() + 5 * 60 * 1000);
      expiresAt.min = toLocalInputValue(min);
      if (!expiresAt.value) expiresAt.value = toLocalInputValue(new Date(Date.now() + 24 * 3600 * 1000));
      expiresAt.focus();
    }
    showError(expiresAt, $('expires-error'), '');
  });

  /** Devuelve { ok, date } con date = null si no vence. */
  function readExpiry() {
    if (duration.value === 'custom') {
      const d = new Date(expiresAt.value);
      if (!expiresAt.value || isNaN(d)) return { ok: false, error: 'Elige la fecha y hora en que vence.' };
      if (d.getTime() < Date.now() + 5 * 60 * 1000) return { ok: false, error: 'La fecha debe ser al menos 5 minutos en el futuro.' };
      return { ok: true, date: d };
    }
    const secs = Number(duration.value);
    return { ok: true, date: secs ? new Date(Date.now() + secs * 1000) : null };
  }


  // ---- Conexión con GitHub (API) -------------------------------------------
  // Con un token fine-grained (Contents: read & write solo en este repo) la página
  // crea y borra links/<código>.url directamente. El token vive solo en este navegador.
  const TOKEN_KEY = 'shortener:token';
  const API = 'https://api.github.com';

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }
  function setToken(t) {
    try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* sin almacenamiento */ }
  }

  async function gh(path, { method = 'GET', body, token = getToken() } = {}) {
    const res = await fetch(API + path, {
      method,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* sin cuerpo */ }
    return { status: res.status, ok: res.ok, data };
  }

  const filePath = (c) => `/repos/${REPO}/contents/links/${encodeURIComponent(c)}.url`;

  function toBase64(text) {
    let bin = '';
    for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function apiError(r) {
    if (r.status === 401) return 'El token no es válido o venció. Vuelve a conectar GitHub.';
    if (r.status === 403 || r.status === 404) return 'El token no tiene permiso de escritura en este repositorio.';
    return (r.data && r.data.message) || `GitHub respondió ${r.status}.`;
  }

  async function verifyToken(token) {
    const r = await gh(`/repos/${REPO}`, { token });
    if (!r.ok) return { ok: false, error: apiError(r) };
    if (!r.data.permissions || !r.data.permissions.push) {
      return { ok: false, error: 'El token no tiene permiso Contents: Read and write en este repositorio.' };
    }
    return { ok: true };
  }

  function renderGhBar() {
    const on = !!getToken();
    $('gh-dot').classList.toggle('is-on', on);
    $('gh-status').textContent = on
      ? 'GitHub conectado: los enlaces se guardan al instante.'
      : 'Sin conectar: cada enlace se confirma en GitHub.';
    $('gh-connect').textContent = on ? 'Desconectar' : 'Conectar GitHub';
  }

  const tokenDialog = $('token-dialog');
  $('token-repo').textContent = REPO.split('/')[1];
  $('token-create').href = 'https://github.com/settings/personal-access-tokens/new?' + new URLSearchParams({
    name: 'Acortador de URL',
    description: 'Crear y borrar enlaces desde ' + new URL(BASE).host,
    target_name: REPO.split('/')[0],
    expires_in: '90',
    contents: 'write'
  });

  $('gh-connect').addEventListener('click', () => {
    if (getToken()) {
      setToken('');
      renderGhBar();
      return;
    }
    $('token-input').value = '';
    showError($('token-input'), $('token-error'), '');
    tokenDialog.showModal();
  });

  $('token-save').addEventListener('click', async () => {
    const input = $('token-input');
    const btn = $('token-save');
    const t = input.value.trim();
    if (!t) { showError(input, $('token-error'), 'Pega el token.'); input.focus(); return; }
    btn.disabled = true;
    btn.textContent = 'Verificando…';
    let v;
    try { v = await verifyToken(t); } catch (e) { v = { ok: false, error: 'No se pudo conectar con GitHub.' }; }
    btn.disabled = false;
    btn.textContent = 'Conectar';
    if (!v.ok) { showError(input, $('token-error'), v.error); input.focus(); return; }
    setToken(t);
    input.value = '';
    tokenDialog.close('ok');
    renderGhBar();
  });
  tokenDialog.addEventListener('click', (e) => { if (e.target === tokenDialog) tokenDialog.close('cancel'); });

  const MODES = {
    random: {
      label: 'Código aleatorio',
      help: 'Se genera automáticamente. Pulsa el botón para pedir otro.',
      readOnly: true, regen: true, inputMode: 'text', placeholder: '',
      make: () => S.randomCode()
    },
    custom: {
      label: 'Tu alias',
      help: 'Minúsculas, números y guiones. Ejemplo: mi-evento',
      readOnly: false, regen: false, inputMode: 'text', placeholder: 'mi-evento',
      make: () => ''
    },
    numeric: {
      label: 'Código numérico',
      help: 'De 4 a 12 dígitos. Puedes escribir el tuyo, por ejemplo 239087.',
      readOnly: false, regen: true, inputMode: 'numeric', placeholder: '239087',
      make: () => S.randomNumericCode()
    }
  };

  function currentMode() {
    return form.elements.mode.value;
  }

  function showError(input, el, message) {
    el.textContent = message;
    el.hidden = !message;
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
  }

  function applyMode() {
    const m = MODES[currentMode()];
    codeLabel.textContent = m.label;
    codeHelp.textContent = m.help;
    code.readOnly = m.readOnly;
    code.inputMode = m.inputMode;
    code.placeholder = m.placeholder;
    code.value = m.make();
    regenerate.hidden = !m.regen;
    showError(code, $('code-error'), '');
  }

  function sanitizeCodeInput() {
    const mode = currentMode();
    if (mode === 'custom') {
      code.value = code.value.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
    } else if (mode === 'numeric') {
      code.value = code.value.replace(/\D/g, '').slice(0, 12);
    }
  }

  /** true = libre, false = en uso, null = no se pudo comprobar. */
  async function isAvailable(c) {
    if (getToken()) {
      try {
        const r = await gh(filePath(c) + '?ref=' + encodeURIComponent(BRANCH));
        if (r.status === 404) return true;
        if (r.ok) return false;
      } catch (e) { /* se intenta con Pages */ }
    }
    try {
      const res = await fetch(BASE + encodeURIComponent(c) + '/', { method: 'HEAD', cache: 'no-store' });
      if (res.status === 404) return true;
      if (res.ok) return false;
      return null;
    } catch (e) {
      return null;
    }
  }

  function loadRecent() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) || []; } catch (e) { return []; }
  }

  function saveRecent(item) {
    const list = [item, ...loadRecent().filter((x) => x.code !== item.code)].slice(0, 20);
    writeStore(STORAGE_KEY, list);
    renderLinks();
  }

  // ---- Tus enlaces ------------------------------------------------------
  // links.json lo genera el build con los enlaces publicados. Se suman los
  // creados en este dispositivo que todavía no aparecen (pendientes de guardar).
  const DELETING_KEY = 'shortener:deleting';
  let published = null; // null = no cargado; [] = vacío
  const linksList = $('links-list');
  const linksStatus = $('links-status');
  const linksSearch = $('links-search');

  function readStore(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* sin almacenamiento */ }
  }

  // Borrados enviados a GitHub en los últimos 10 minutos (aún pueden salir en links.json).
  function deletingSet() {
    const now = Date.now();
    const all = readStore(DELETING_KEY, {});
    const fresh = Object.fromEntries(Object.entries(all).filter(([, t]) => now - t < 10 * 60 * 1000));
    writeStore(DELETING_KEY, fresh);
    return fresh;
  }

  async function loadPublished() {
    try {
      const res = await fetch(BASE + 'links.json', { cache: 'no-store' });
      if (!res.ok) throw new Error(res.status);
      published = await res.json();
    } catch (e) {
      published = [];
      linksStatus.textContent = 'No se pudo cargar la lista de enlaces publicados.';
    }
    renderLinks();
  }

  function allLinks() {
    const now = Date.now();
    const pub = (published || []).map((l) => ({
      code: l.code, url: l.url, expires: l.expires ? Date.parse(l.expires) : null, state: 'published'
    }));
    const known = new Set(pub.map((l) => l.code));
    const local = loadRecent()
      .filter((l) => !known.has(l.code))
      .map((l) => ({ ...l, state: l.saved ? 'saved' : 'pending' }));
    const deleting = deletingSet();
    return [...local, ...pub]
      .filter((l) => !l.expires || l.expires > now)
      .map((l) => (deleting[l.code] && l.state === 'published' ? { ...l, state: 'deleting' } : l));
  }

  function renderLinks() {
    if (published === null) return;
    const q = linksSearch.value.trim().toLowerCase();
    const items = allLinks();
    const shown = items.filter((l) => !q || l.code.toLowerCase().includes(q) || l.url.toLowerCase().includes(q));

    $('links-count').textContent = items.length ? String(items.length) : '';
    linksList.replaceChildren();
    const msg = !items.length
      ? 'Todavía no hay enlaces.'
      : !shown.length ? 'Ningún enlace coincide con la búsqueda.' : '';
    linksStatus.textContent = msg;

    for (const item of shown) {
      const li = document.createElement('li');
      li.className = 'link-row' + (item.state === 'deleting' ? ' is-deleting' : '');

      const main = document.createElement('div');
      main.className = 'link-main';
      const a = document.createElement('a');
      a.href = BASE + item.code + '/';
      a.className = 'link-code';
      a.textContent = '/' + item.code;
      a.target = '_blank';
      a.rel = 'noopener';
      const dest = document.createElement('span');
      dest.className = 'link-target';
      dest.textContent = item.url;
      dest.title = item.url;
      const meta = document.createElement('span');
      meta.className = 'link-meta';
      const parts = [item.expires ? 'Vence ' + dateFmt.format(new Date(item.expires)) : 'Permanente'];
      if (item.state === 'pending') parts.push('Pendiente de guardar');
      if (item.state === 'saved') parts.push('Guardado · ya funciona');
      if (item.state === 'deleting') parts.push('Borrado en proceso');
      meta.textContent = parts.join(' · ');
      main.append(a, dest, meta);

      const actions = document.createElement('div');
      actions.className = 'link-actions';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-small btn-secondary';
      copy.textContent = 'Copiar';
      copy.setAttribute('aria-label', `Copiar enlace /${item.code}`);
      copy.addEventListener('click', async () => {
        copy.textContent = (await copyText(BASE + item.code + '/')) ? '¡Copiado!' : 'Error';
        setTimeout(() => { copy.textContent = 'Copiar'; }, 1500);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-small btn-danger-outline';
      del.textContent = 'Borrar';
      del.disabled = item.state === 'deleting';
      del.setAttribute('aria-label', `Borrar enlace /${item.code}`);
      del.addEventListener('click', () => confirmDelete(item, del));
      actions.append(copy, del);

      li.append(main, actions);
      linksList.append(li);
    }
  }

  // ---- Modal de confirmación ---------------------------------------------
  const dialog = $('confirm-dialog');
  let pendingDelete = null;
  let returnFocus = null;

  function confirmDelete(item, trigger) {
    pendingDelete = item;
    returnFocus = trigger;
    $('confirm-code').textContent = '/' + item.code;
    $('confirm-target').textContent = item.url;
    const direct = !!getToken();
    $('confirm-note').textContent = item.state === 'pending'
      ? 'Este enlace no está guardado. Solo se quitará de la lista de este dispositivo.'
      : direct
        ? 'El enlace se borrará del repositorio ahora mismo. No se puede deshacer.'
        : 'Se abrirá GitHub para confirmar el borrado con "Commit changes". No se puede deshacer.';
    $('confirm-ok').textContent = item.state === 'pending' ? 'Quitar de la lista' : direct ? 'Borrar' : 'Borrar en GitHub';
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else if (window.confirm(`¿Borrar /${item.code}?`)) {
      doDelete(item);
    }
  }

  async function deleteViaApi(c) {
    const ref = '?ref=' + encodeURIComponent(BRANCH);
    const cur = await gh(filePath(c) + ref);
    if (cur.status === 404) return { ok: true }; // ya no existe
    if (!cur.ok) return { ok: false, error: apiError(cur) };
    const r = await gh(filePath(c), {
      method: 'DELETE',
      body: { message: `Borrar enlace corto /${c}`, sha: cur.data.sha, branch: BRANCH }
    });
    return r.ok ? { ok: true } : { ok: false, error: apiError(r) };
  }

  async function doDelete(item) {
    let notice = '';
    const forget = () => writeStore(STORAGE_KEY, loadRecent().filter((l) => l.code !== item.code));
    if (item.state === 'pending') {
      forget();
    } else if (getToken()) {
      writeStore(DELETING_KEY, { ...deletingSet(), [item.code]: Date.now() });
      renderLinks();
      let r;
      try { r = await deleteViaApi(item.code); } catch (e) { r = { ok: false, error: 'No se pudo conectar con GitHub.' }; }
      if (r.ok) {
        forget();
        published = (published || []).filter((l) => l.code !== item.code);
        notice = `/${item.code} borrado.`;
      } else {
        const d = deletingSet();
        delete d[item.code];
        writeStore(DELETING_KEY, d);
        notice = 'No se pudo borrar: ' + r.error;
      }
    } else {
      window.open(S.buildGithubDeleteUrl({ repo: REPO, branch: BRANCH, code: item.code }), '_blank', 'noopener');
      writeStore(DELETING_KEY, { ...deletingSet(), [item.code]: Date.now() });
      forget();
    }
    renderLinks();
    if (notice) linksStatus.textContent = notice;
  }

  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'ok' && pendingDelete) doDelete(pendingDelete);
    pendingDelete = null;
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
  });
  // Clic fuera del contenido cierra el modal.
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close('cancel');
  });

  linksSearch.addEventListener('input', renderLinks);

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand && document.execCommand('copy');
      ta.remove();
      return !!ok;
    }
  }

  form.addEventListener('change', (e) => {
    if (e.target.name === 'mode') applyMode();
  });
  code.addEventListener('input', sanitizeCodeInput);
  regenerate.addEventListener('click', () => {
    code.value = MODES[currentMode()].make();
    showError(code, $('code-error'), '');
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    result.hidden = true;

    const u = S.normalizeTargetUrl(target.value, location.hostname);
    showError(target, $('target-error'), u.ok ? '' : u.error);
    const c = S.validateCode(currentMode(), code.value);
    showError(code, $('code-error'), c.ok ? '' : c.error);
    const x = readExpiry();
    showError(expiresAt, $('expires-error'), x.ok ? '' : x.error);
    if (!u.ok) { target.focus(); return; }
    if (!c.ok) { code.focus(); return; }
    if (!x.ok) { expiresAt.focus(); return; }
    let directService = null;
    if ($('direct-download').checked) {
      const d = S.toDirectDownload(u.url);
      u.url = d.url;
      directService = d.service;
    }
    // Se redondea al minuto para que el archivo quede legible.
    const expDate = x.date ? new Date(Math.ceil(x.date.getTime() / 60000) * 60000) : null;
    target.value = u.url;

    const expires = expDate ? S.toUtcString(expDate) : null;
    const direct = !!getToken();
    submit.disabled = true;
    submit.textContent = direct ? 'Guardando…' : 'Comprobando…';

    let saved = false;
    let error = '';
    if (direct) {
      try {
        const r = await gh(filePath(c.code), {
          method: 'PUT',
          body: {
            message: `Agregar enlace corto /${c.code}`,
            content: toBase64(S.linkFileContent(u.url, expires)),
            branch: BRANCH
          }
        });
        if (r.ok) saved = true;
        else if (r.status === 422) error = `“${c.code}” ya está en uso. Elige otro.`;
        else error = apiError(r);
      } catch (err) {
        error = 'No se pudo conectar con GitHub.';
      }
    } else if ((await isAvailable(c.code)) === false) {
      error = `“${c.code}” ya está en uso. Elige otro.`;
    }
    submit.disabled = false;
    submit.textContent = 'Acortar enlace';

    if (error) {
      showError(code, $('code-error'), error);
      code.focus();
      return;
    }

    const link = BASE + c.code + '/';
    shortUrl.textContent = link;
    $('result-direct').hidden = !saved;
    $('result-manual').hidden = saved;
    $('open-link').href = link;
    githubLink.href = S.buildGithubNewFileUrl({ repo: REPO, branch: BRANCH, code: c.code, url: u.url, expires });
    $('direct-note').hidden = !directService;
    $('direct-note').textContent = directService ? `Convertido a descarga directa de ${directService}.` : '';
    expiresNote.hidden = !expDate;
    expiresNote.textContent = expDate ? `Vence el ${dateFmt.format(expDate)}.` : '';
    copyBtn.textContent = 'Copiar';
    result.hidden = false;
    result.querySelector('.result-label').focus();
    saveRecent({ code: c.code, url: u.url, expires: expDate ? expDate.getTime() : null, saved });
    if (saved && currentMode() !== 'custom') code.value = MODES[currentMode()].make();
  });

  copyBtn.addEventListener('click', async () => {
    copyBtn.textContent = (await copyText(shortUrl.textContent)) ? '¡Copiado!' : 'No se pudo copiar';
  });

  renderGhBar();
  applyMode();
  loadPublished();
})();
