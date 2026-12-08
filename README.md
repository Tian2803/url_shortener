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
rama enlaces                main
links/239087.url ──►  generador (Rust)  ──►  _site/239087/index.html  ──►  GitHub Pages
 (URL de destino)     valida y genera       (redirección instantánea)
```

1. Cada enlace es un archivo `links/<código>.url` que contiene la URL de destino. Los enlaces viven en la rama **`enlaces`**, separados del código, así que crear o borrar enlaces **no agrega commits a `main`**.
2. Cuando cambia un enlace, el workflow `publicar.yml` de la rama `enlaces` lanza la publicación. También se publica en cada push de código a `main`. La Action [`pages.yml`](.github/workflows/pages.yml) toma el código de `main` y los enlaces de `enlaces` y hace tres cosas:
   - corre las pruebas;
   - compila y ejecuta el generador, que valida **todos** los enlaces y crea una página de redirección por código;
   - publica `_site/` en GitHub Pages.
3. Si un enlace no es válido (protocolo distinto de http/https, código reservado o mal formado, duplicado), el build falla y no se publica nada.

### Crear un enlace

**Desde la página, con GitHub conectado (recomendado):** pega la URL, elige el código y la duración y pulsa *Acortar enlace*. La página guarda `links/<código>.url` directamente con la API de GitHub y el enlace **funciona al instante**.

Para conectar, pulsa **Conectar GitHub** en la página:

1. Abre el enlace *Crea un token en GitHub*. El formulario del token se abre con el nombre, 90 días de duración y el permiso **Contents: Read and write** ya puestos.
2. En **Repository access** elige **Only select repositories → url_shortener**.
3. Genera el token, pégalo en la página y pulsa **Conectar**. La página verifica que tenga permiso de escritura.

El token se guarda **solo en ese navegador** (`localStorage`) y solo puede editar archivos de este repositorio. Para quitarlo, pulsa **Desconectar**. También puedes revocarlo en GitHub → Settings → Developer settings.

**Sin conectar:** la página abre GitHub con el archivo listo y tú confirmas con **Commit changes**.

### Descarga directa

Si la URL es de **Google Drive** (`/file/d/…/view` u `open?id=…`) o de **Dropbox** (`dl=0`), la página la convierte en un enlace de descarga directa. Así el enlace corto descarga el archivo en lugar de abrir la vista previa, algo útil en Downloader o Fire TV. Se puede desactivar con la casilla debajo del campo de la URL.

### Funciona al instante

GitHub Pages tarda alrededor de un minuto en publicar cada cambio. Mientras tanto, la página `404.html` lee `links/<código>.url` directamente del repositorio (`raw.githubusercontent.com`) y redirige. Cuando Pages termina de publicar, el enlace ya tiene su propia página de redirección.

**A mano:**

```bash
git switch enlaces
echo "https://ejemplo.com/pagina" > links/mi-evento.url
git add links/mi-evento.url && git commit -m "Agregar enlace /mi-evento" && git push
```

Para cambiar el destino, edita el archivo. Para borrar el enlace, elimina el archivo.

### Ver y borrar enlaces

La sección **Tus enlaces** muestra todos los enlaces publicados, con el destino, el vencimiento, un buscador y botones para **Copiar** y **Borrar**.

- La lista sale de `links.json`, que el generador crea en cada build con los enlaces activos. Es pública, igual que la rama `enlaces` del repositorio.
- Los enlaces que creaste en este dispositivo y todavía no aparecen publicados salen como *Pendiente de guardar o publicar*.
- **Borrar** abre un modal de confirmación. Con GitHub conectado, el archivo se borra en ese momento. Sin conectar, se abre GitHub con el borrado listo para confirmar con **Commit changes**. La página publicada del enlace desaparece en el siguiente despliegue, en un minuto aproximadamente.

### Duración (enlaces que vencen)

En el formulario eliges **Sin vencimiento**, **1 hora**, **1 día**, **7 días**, **30 días** o una **fecha y hora específica**. El vencimiento queda en una segunda línea del archivo, en UTC:

```
https://ejemplo.com/app.apk
expira=2026-12-13T20:00:00Z
```

- **Al vencer**, la página del enlace deja de redirigir en ese mismo momento y muestra "Este enlace ya venció". La hora se revisa en el navegador.
- **Cada hora**, una tarea programada de la Action borra del repositorio los archivos vencidos y vuelve a publicar el sitio. Si no venció nada, termina en segundos sin publicar.
- Los builds también omiten los enlaces vencidos que aún no se hayan borrado.
- GitHub pausa las tareas programadas si el repositorio pasa 60 días sin actividad. Si eso pasa, actívala de nuevo en *Actions*.

## Consumo de GitHub Actions

- En repositorios **públicos**, los runners estándar (`ubuntu-latest`) son gratis y no consumen minutos. En privados se descuentan de la cuota del plan.
- En `main`, el workflow solo corre cuando cambian `web/`, `generator/` o el propio workflow. Editar el README no lo dispara. Cada cambio en un enlace dispara una sola publicación.
- `concurrency` cancela la ejecución anterior si llegan varios commits seguidos.
- Usa caché de Cargo y compila una sola vez en modo debug, así una ejecución tarda menos de un minuto.
- Tiene `timeout-minutes` (10 y 5) para que una ejecución trabada no siga corriendo.
- La limpieza de cada hora solo compila y publica cuando de verdad borró algún enlace.
- El artefacto se borra al día siguiente (`retention-days: 1`) para no ocupar almacenamiento.
- Los PR de forks solo validan, no despliegan. Además, GitHub pide aprobación para ejecutar workflows de colaboradores nuevos.

## Estructura

```
web/                 Página (HTML, CSS y JS sin frameworks ni dependencias)
  index.html         Formulario del acortador
  404.html           Página de "enlace no encontrado"
  assets/            core.js (lógica), app.js (interfaz), styles.css, íconos
  manifest.webmanifest, robots.txt, sitemap.xml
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
- **Compartir:** Open Graph y Twitter Card con imagen de 1200×630, `manifest.webmanifest` e íconos con esquinas redondeadas (también el *maskable*, con el cuadro dentro de la zona segura).

> Nota: en un sitio de proyecto (`usuario.github.io/repo/`) Google solo lee el `robots.txt` de la raíz del dominio. El sitemap se puede enviar en Search Console.

## Activar GitHub Pages

1. **Settings → Pages → Build and deployment → Source:** elige **GitHub Actions**.
2. **Settings → Environments → github-pages → Deployment branches:** debe permitir `main`.
3. Haz un push a `main`, o ejecuta la Action a mano desde la pestaña *Actions*.

> GitHub Pages en repositorios **privados** requiere GitHub Pro, Team o Enterprise. Con una cuenta gratuita, el repositorio tiene que ser público. Aun en un repo privado, el sitio publicado es público.

La rama que publica el código se define en `branches:` dentro de `.github/workflows/pages.yml`. Los enlaces siempre se guardan en la rama `enlaces` (variable `LINKS_BRANCH`).

## Desarrollo local

Requisitos: Rust (stable) y Python 3 para servir los archivos.

```bash
cargo test --manifest-path generator/Cargo.toml

# Generar y servir en http://localhost:8000/url_shortener/
git worktree add ../enlaces enlaces   # los enlaces, en otra carpeta
cargo run --release --manifest-path generator/Cargo.toml -- --links ../enlaces/links \
  --out /tmp/srv/url_shortener --base-url http://localhost:8000/url_shortener/
python3 -m http.server 8000 -d /tmp/srv
```

Opciones del generador: `--web`, `--links`, `--out`, `--base-url`, `--repo`, `--branch` y `--prune-only` (solo borra los enlaces vencidos). También acepta las variables `BASE_URL`, `GITHUB_REPOSITORY` y `LINKS_BRANCH`.

## Ramas

- `main`: producción. Solo código; desde aquí se publica GitHub Pages.
- `enlaces`: los enlaces cortos (`links/*.url`). La página la edita directamente, sin tocar `main`.
- `dev-sebas`: desarrollo. Los cambios se prueban aquí y luego se pasan a `main`.
