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
    const visible = list.filter((x) => !x.expires || x.expires > Date.now());
    for (const item of visible) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = BASE + item.code + '/';
      a.textContent = '/' + item.code;
      a.rel = 'noopener';
      const span = document.createElement('span');
      span.className = 'recent-target';
      span.textContent = item.url;
      li.append(a, span);
      if (item.expires) {
        const exp = document.createElement('span');
        exp.className = 'recent-expires';
        exp.textContent = 'Vence ' + dateFmt.format(new Date(item.expires));
        li.append(exp);
      }
      ul.append(li);
    }
    $('recent').hidden = visible.length === 0;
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
    const x = readExpiry();
    showError(expiresAt, $('expires-error'), x.ok ? '' : x.error);
    if (!u.ok) { target.focus(); return; }
    if (!c.ok) { code.focus(); return; }
    if (!x.ok) { expiresAt.focus(); return; }
    // Se redondea al minuto para que el archivo quede legible.
    const expDate = x.date ? new Date(Math.ceil(x.date.getTime() / 60000) * 60000) : null;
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
    githubLink.href = S.buildGithubNewFileUrl({
      repo: REPO, branch: BRANCH, code: c.code, url: u.url,
      expires: expDate ? S.toUtcString(expDate) : null
    });
    expiresNote.hidden = !expDate;
    expiresNote.textContent = expDate ? `Vence el ${dateFmt.format(expDate)}.` : '';
    copyBtn.textContent = 'Copiar';
    result.hidden = false;
    result.querySelector('.result-label').focus();
    saveRecent({ code: c.code, url: u.url, expires: expDate ? expDate.getTime() : null });
  });

  copyBtn.addEventListener('click', async () => {
    copyBtn.textContent = (await copyText(shortUrl.textContent)) ? '¡Copiado!' : 'No se pudo copiar';
  });

  applyMode();
  renderRecent();
})();
