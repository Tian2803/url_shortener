# Acortador de URL

Acortador de enlaces publicado con **GitHub Pages**. Un generador en **Rust** valida y construye el sitio estático. Cada enlace corto puede ser:

| Tipo | Ejemplo | Regla |
|------|---------|-------|
| Aleatorio | `/aZ7kq3` | 6 caracteres sin ambigüedades (sin 0/O, 1/l/I) |
| Personalizado | `/mi-evento` | 1–50 letras minúsculas, números o guiones |
| Código numérico | `/239087` | 4–12 dígitos, sin empezar por 0 |

URL del sitio: `https://tian2803.github.io/url_shortener/`

## Cómo funciona

GitHub Pages solo sirve archivos estáticos, así que no hay servidor ni base de datos:

```
links/239087.url ──►  generador (Rust)  ──►  _site/239087/index.html  ──►  GitHub Pages
 (URL de destino)     valida y genera       (redirección instantánea)
```

1. Cada enlace es un archivo `links/<código>.url` que contiene una sola línea: la URL de destino.
2. En cada push a `dev-sebas`, la Action [`pages.yml`](.github/workflows/pages.yml) hace tres cosas:
   - corre las pruebas;
   - compila y ejecuta el generador, que valida **todos** los enlaces y crea una página de redirección por código;
   - publica `_site/` en GitHub Pages.
3. Si un enlace no es válido (protocolo distinto de http/https, código reservado o mal formado, duplicado), el build falla y no se publica nada.

### Código de acceso

El sitio es público y cualquiera puede usar los enlaces cortos, pero el formulario para **crear** enlaces pide un código de acceso.

- El código se guarda como secreto `ACCESS_CODE` en **Settings → Secrets and variables → Actions → New repository secret**. Nunca está en el repositorio.
- En cada build, la Action calcula un hash PBKDF2-SHA256 (600.000 iteraciones, sal aleatoria) y solo publica ese hash. El navegador compara el código escrito contra el hash.
- Si falta el secreto, el build falla y no se publica un sitio sin protección.
- Para cambiar el código, actualiza el secreto y vuelve a ejecutar la Action.

El código solo oculta el formulario. La protección real es que **guardar un enlace exige permiso de escritura en el repositorio**: aunque alguien adivinara el código, no podría crear enlaces sin ser colaborador. Las visitas a los enlaces no ejecutan ninguna Action.

### Crear un enlace

**Desde la página:** pega la URL, elige el tipo de código y pulsa *Acortar enlace*. La página comprueba que el código esté libre y abre GitHub con el archivo `links/<código>.url` ya relleno. Pulsa **Commit changes** y en más o menos un minuto el enlace queda activo. Necesitas permiso de escritura en el repositorio.

**A mano:**

```bash
echo "https://ejemplo.com/pagina" > links/mi-evento.url
git add links/mi-evento.url && git commit -m "Agregar enlace /mi-evento" && git push
```

Para cambiar el destino, edita el archivo. Para borrar el enlace, elimina el archivo.

## Consumo de GitHub Actions

- En repositorios **públicos**, los runners estándar (`ubuntu-latest`) son gratis y no consumen minutos. En privados se descuentan de la cuota del plan.
- El workflow solo corre cuando cambian `web/`, `links/`, `generator/` o el propio workflow. Editar el README no lo dispara.
- `concurrency` cancela la ejecución anterior si llegan varios commits seguidos.
- Usa caché de Cargo y compila una sola vez en modo debug, así una ejecución tarda menos de un minuto.
- Tiene `timeout-minutes` (10 y 5) para que una ejecución trabada no siga corriendo.
- El artefacto se borra al día siguiente (`retention-days: 1`) para no ocupar almacenamiento.
- Los PR de forks solo validan, no despliegan. Además, GitHub pide aprobación para ejecutar workflows de colaboradores nuevos.

## Estructura

```
web/                 Página (HTML, CSS y JS sin frameworks ni dependencias)
  index.html         Formulario del acortador
  404.html           Página de "enlace no encontrado"
  assets/            core.js (lógica), app.js (interfaz), styles.css, íconos
  manifest.webmanifest, robots.txt, sitemap.xml
links/               Un archivo .url por enlace corto
generator/           Generador en Rust (solo biblioteca estándar)
.github/workflows/   Build y deploy a GitHub Pages
```

`web/` usa marcadores que el generador reemplaza: `{{BASE_URL}}`, `{{BASE_PATH}}`, `{{REPO}}` y `{{BRANCH}}`. Si cambias a un dominio propio, no hay que tocar el HTML: la Action toma la URL de Pages automáticamente.

## Guía de Google aplicada

La página sigue la [Guía de optimización en buscadores de Google](https://developers.google.com/search/docs/fundamentals/seo-starter-guide), las [Core Web Vitals](https://web.dev/articles/vitals) y las recomendaciones de accesibilidad de Lighthouse:

- **SEO:** `title` y `meta description` únicos, URL canónica, `lang="es"`, un solo `h1` con jerarquía de encabezados, `sitemap.xml`, `robots.txt` y datos estructurados JSON-LD (`WebApplication`).
- **Redirecciones:** cada enlace corto usa `meta refresh` en 0 segundos (Google lo trata como redirección permanente), `canonical` hacia el destino y `noindex`, para que no aparezcan como contenido duplicado.
- **Rendimiento (LCP, INP, CLS):** sin fuentes web ni librerías externas, scripts con `defer`, CSS de unos 8 KB, imágenes con `width`/`height` y sin saltos de diseño.
- **Móvil:** `viewport`, diseño responsive, botones y campos de al menos 48 px.
- **Accesibilidad:** etiquetas en todos los campos, `fieldset`/`legend`, errores con `role="alert"`, resultado con `aria-live`, enlace "Saltar al contenido", foco visible, contraste AA, `prefers-reduced-motion` y modo oscuro.
- **Seguridad:** Content-Security-Policy, solo se aceptan destinos `http(s)` (se bloquea `javascript:`), escape de HTML/JS en las redirecciones y doble validación (navegador y build).
- **Compartir:** Open Graph y Twitter Card con imagen de 1200×630, `manifest.webmanifest` e íconos (incluido el *maskable*).

> Nota: en un sitio de proyecto (`usuario.github.io/repo/`) Google solo lee el `robots.txt` de la raíz del dominio. El sitemap se puede enviar en Search Console.

## Activar GitHub Pages

1. **Settings → Pages → Build and deployment → Source:** elige **GitHub Actions**.
2. **Settings → Environments → github-pages → Deployment branches:** agrega `dev-sebas`. Por defecto solo se permite la rama principal.
3. Haz un push a `dev-sebas`, o ejecuta la Action a mano desde la pestaña *Actions*.

> GitHub Pages en repositorios **privados** requiere GitHub Pro, Team o Enterprise. Con una cuenta gratuita, el repositorio tiene que ser público. Aun en un repo privado, el sitio publicado es público.

Para pasar a producción, cambia `branches: [dev-sebas]` por `main` en `.github/workflows/pages.yml`. El formulario guarda los enlaces nuevos en la rama que está publicada.

## Desarrollo local

Requisitos: Rust (stable) y Python 3 para servir los archivos.

```bash
cargo test --manifest-path generator/Cargo.toml

# Generar y servir en http://localhost:8000/url_shortener/
cargo run --release --manifest-path generator/Cargo.toml -- \
  --out /tmp/srv/url_shortener --base-url http://localhost:8000/url_shortener/
python3 -m http.server 8000 -d /tmp/srv
```

Opciones del generador: `--web`, `--links`, `--out`, `--base-url`, `--repo` y `--branch`. También acepta las variables `BASE_URL`, `GITHUB_REPOSITORY` y `LINKS_BRANCH`.

## Ramas

- `main`: rama estable.
- `dev-sebas`: desarrollo. Desde aquí se publica GitHub Pages por ahora.
