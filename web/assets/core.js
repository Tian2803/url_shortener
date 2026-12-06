/*
 * Lógica pura del acortador (sin DOM). En el navegador queda en window.Shortener.
 * Las mismas reglas se validan otra vez en el build (generator/src/main.rs).
 */
(function (root) {
  'use strict';

  // Sin caracteres ambiguos (0/O, 1/l/I) para que el código se pueda dictar.
  const RANDOM_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  // Rutas que usa el propio sitio y no pueden ser códigos (igual que en Rust).
  const RESERVED = new Set([
    'assets', 'index', 'index.html', '404', '404.html', 'robots.txt',
    'sitemap.xml', 'manifest.webmanifest', 'favicon.ico', '.nojekyll', 'links.json'
  ]);

  const ALIAS_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
  const NUMERIC_RE = /^[1-9][0-9]{3,11}$/;
  const RANDOM_RE = /^[A-Za-z0-9]{6}$/;

  function randomInt(max) {
    const buf = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / max) * max; // evita sesgo de módulo
    do { root.crypto.getRandomValues(buf); } while (buf[0] >= limit);
    return buf[0] % max;
  }

  function randomCode(length = 6) {
    let out = '';
    for (let i = 0; i < length; i++) out += RANDOM_ALPHABET[randomInt(RANDOM_ALPHABET.length)];
    return out;
  }

  // El primer dígito nunca es 0 para que el código no pierda dígitos en hojas de cálculo.
  function randomNumericCode(length = 6) {
    let out = String(1 + randomInt(9));
    for (let i = 1; i < length; i++) out += String(randomInt(10));
    return out;
  }

  /** Normaliza la URL de destino. Devuelve { ok, url } o { ok:false, error }. */
  function normalizeTargetUrl(input, siteHost) {
    let value = String(input || '').trim();
    if (!value) return { ok: false, error: 'Escribe la URL que quieres acortar.' };
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = 'https://' + value;

    let url;
    try { url = new URL(value); } catch (e) {
      return { ok: false, error: 'Esa URL no es válida. Ejemplo: https://ejemplo.com/pagina' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, error: 'Solo se permiten enlaces http:// o https://.' };
    }
    if (!url.hostname.includes('.') && url.hostname !== 'localhost') {
      return { ok: false, error: 'Falta el dominio. Ejemplo: https://ejemplo.com' };
    }
    if (url.username || url.password) {
      return { ok: false, error: 'La URL no puede incluir usuario o contraseña.' };
    }
    if (siteHost && url.hostname.toLowerCase() === siteHost.toLowerCase()) {
      return { ok: false, error: 'No puedes acortar un enlace de este mismo acortador.' };
    }
    if (url.href.length > 2000) {
      return { ok: false, error: 'La URL es demasiado larga (máximo 2000 caracteres).' };
    }
    return { ok: true, url: url.href };
  }

  /**
   * Convierte enlaces de "ver archivo" en descarga directa, para que el enlace
   * corto descargue de inmediato (útil en Downloader / Fire TV).
   * Devuelve { url, service } con service = null si no hubo cambio.
   */
  function toDirectDownload(href) {
    let u;
    try { u = new URL(href); } catch (e) { return { url: href, service: null }; }
    const host = u.hostname.toLowerCase();

    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const m = /\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(u.pathname);
      const id = m ? m[1] : (/^\/(open|uc)$/.test(u.pathname) ? u.searchParams.get('id') : null);
      if (id && /^[A-Za-z0-9_-]{10,}$/.test(id)) {
        // confirm=t evita la página de "no se pudo analizar en busca de virus" en archivos grandes.
        return { url: `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`, service: 'Google Drive' };
      }
    }
    if ((host === 'www.dropbox.com' || host === 'dropbox.com') && u.searchParams.get('dl') !== '1') {
      u.searchParams.set('dl', '1');
      return { url: u.href, service: 'Dropbox' };
    }
    return { url: u.href, service: null };
  }

  /** Valida el código según el modo: 'random' | 'custom' | 'numeric'. */
  function validateCode(mode, rawCode) {
    let code = String(rawCode || '').trim();
    if (mode === 'custom') code = code.toLowerCase();
    if (!code) return { ok: false, error: 'Escribe un código.' };
    if (RESERVED.has(code.toLowerCase())) {
      return { ok: false, error: `“${code}” está reservado por el sitio. Elige otro.` };
    }
    if (mode === 'numeric' && !NUMERIC_RE.test(code)) {
      return { ok: false, error: 'Usa de 4 a 12 dígitos, sin empezar por 0.' };
    }
    if (mode === 'custom' && !ALIAS_RE.test(code)) {
      return { ok: false, error: 'Usa hasta 50 letras minúsculas, números o guiones (sin guion al inicio ni al final).' };
    }
    if (mode === 'random' && !RANDOM_RE.test(code)) {
      return { ok: false, error: 'Código aleatorio no válido. Genera otro.' };
    }
    return { ok: true, code };
  }

  /**
   * URL del editor de "nuevo archivo" de GitHub ya relleno con links/<código>.url.
   * Al confirmar el commit, la Action compila el sitio con Rust y lo publica.
   */
  function buildGithubNewFileUrl({ repo, branch, code, url, expires }) {
    const params = new URLSearchParams({
      filename: `links/${code}.url`,
      value: linkFileContent(url, expires),
      message: `Agregar enlace corto /${code}`
    });
    return `https://github.com/${repo}/new/${encodeURIComponent(branch)}?${params.toString()}`;
  }

  /** Contenido de links/<código>.url: la URL y, opcional, la línea expira=. */
  function linkFileContent(url, expires) {
    return url + '\n' + (expires ? `expira=${expires}\n` : '');
  }

  /** Lee el contenido de un .url (para la redirección instantánea del 404). */
  function parseLinkFile(text) {
    const lines = String(text).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (!lines.length) return null;
    let expires = null;
    for (const line of lines.slice(1)) {
      const m = /^expira=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z)$/.exec(line);
      if (!m) return null;
      expires = Date.parse(m[1]);
    }
    return { url: lines[0], expires };
  }

  /** URL de GitHub que pide confirmar el borrado de links/<código>.url. */
  function buildGithubDeleteUrl({ repo, branch, code }) {
    return `https://github.com/${repo}/delete/${encodeURIComponent(branch)}/links/${encodeURIComponent(code)}.url`;
  }

  /** Fecha → "2026-12-13T20:00:00Z" (UTC, sin milisegundos), el formato que valida el generador. */
  function toUtcString(date) {
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  root.Shortener = {
    toUtcString,
    toDirectDownload,
    linkFileContent,
    parseLinkFile,
    buildGithubDeleteUrl,
    randomCode, randomNumericCode, normalizeTargetUrl, validateCode, buildGithubNewFileUrl
  };
})(self);
