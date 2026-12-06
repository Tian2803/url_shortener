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
    const list = [item, ...loadRecent().filter((x) => x.code !== item.code)].slice(0, 10);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch (e) { /* sin almacenamiento */ }
    renderRecent();
  }

  function renderRecent() {
    const list = loadRecent();
    const ul = $('recent-list');
    ul.replaceChildren();
    for (const item of list) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = BASE + item.code + '/';
      a.textContent = '/' + item.code;
      a.rel = 'noopener';
      const span = document.createElement('span');
      span.className = 'recent-target';
      span.textContent = item.url;
      li.append(a, span);
      ul.append(li);
    }
    $('recent').hidden = list.length === 0;
  }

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
    if (!u.ok) { target.focus(); return; }
    if (!c.ok) { code.focus(); return; }
    target.value = u.url;

    submit.disabled = true;
    submit.textContent = 'Comprobando…';
    const free = await isAvailable(c.code);
    submit.disabled = false;
    submit.textContent = 'Acortar enlace';

    if (free === false) {
      showError(code, $('code-error'), `“${c.code}” ya está en uso. Elige otro.`);
      code.focus();
      return;
    }

    const link = BASE + c.code + '/';
    shortUrl.textContent = link;
    githubLink.href = S.buildGithubNewFileUrl({ repo: REPO, branch: BRANCH, code: c.code, url: u.url });
    copyBtn.textContent = 'Copiar';
    result.hidden = false;
    result.querySelector('.result-label').focus();
    saveRecent({ code: c.code, url: u.url });
  });

  copyBtn.addEventListener('click', async () => {
    copyBtn.textContent = (await copyText(shortUrl.textContent)) ? '¡Copiado!' : 'No se pudo copiar';
  });

  // ---- Código de acceso -------------------------------------------------
  // El hash PBKDF2 lo genera la Action a partir del secreto ACCESS_CODE; el código
  // nunca está en el repositorio. Esto oculta el formulario: la protección real
  // es que guardar un enlace exige permiso de escritura en GitHub.
  const ACCESS = document.body.dataset;
  const UNLOCK_KEY = 'shortener:unlocked';
  const gate = $('gate');

  async function deriveHex(codeText) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(codeText), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(ACCESS.accessSalt), iterations: Number(ACCESS.accessIter) },
      key, 256);
    return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function unlock() {
    gate.hidden = true;
    form.hidden = false;
    applyMode();
    renderRecent();
  }

  function isUnlocked() {
    if (!ACCESS.accessHash) return true; // sin código configurado (desarrollo local)
    try { return sessionStorage.getItem(UNLOCK_KEY) === ACCESS.accessHash; } catch (e) { return false; }
  }

  gate.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('access-code');
    const btn = $('gate-submit');
    if (!input.value) { showError(input, $('access-error'), 'Escribe el código de acceso.'); return; }
    btn.disabled = true;
    btn.textContent = 'Verificando…';
    let ok = false;
    try { ok = (await deriveHex(input.value)) === ACCESS.accessHash; } catch (err) { ok = false; }
    btn.disabled = false;
    btn.textContent = 'Entrar';
    if (!ok) {
      showError(input, $('access-error'), 'Código incorrecto.');
      input.select();
      return;
    }
    try { sessionStorage.setItem(UNLOCK_KEY, ACCESS.accessHash); } catch (err) { /* sin almacenamiento */ }
    input.value = '';
    unlock();
    target.focus();
  });

  if (isUnlocked()) {
    unlock();
  } else {
    gate.hidden = false;
  }
})();
