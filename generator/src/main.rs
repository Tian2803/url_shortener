//! Generador del acortador de URL.
//!
//! Lee `links/<código>.url` (una URL por archivo), valida todos los enlaces y
//! construye el sitio estático para GitHub Pages:
//!
//! - copia `web/` al directorio de salida, reemplazando `{{BASE_URL}}`,
//!   `{{BASE_PATH}}`, `{{REPO}}` y `{{BRANCH}}` en los archivos de texto;
//! - crea `<código>/index.html` con una redirección instantánea por enlace.
//!
//! Si un enlace no es válido el programa termina con error y el deploy no ocurre.
//! Solo usa la biblioteca estándar.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

/// Rutas que usa el propio sitio y no pueden ser códigos.
const RESERVED: &[&str] = &[
    "assets",
    "index",
    "index.html",
    "404",
    "404.html",
    "robots.txt",
    "sitemap.xml",
    "manifest.webmanifest",
    "favicon.ico",
    ".nojekyll",
    "links.json",
];

const MAX_CODE_LEN: usize = 50;
const MAX_URL_LEN: usize = 2000;
const TEMPLATED_EXTENSIONS: &[&str] = &["html", "xml", "txt", "webmanifest", "js", "css", "json"];

#[derive(Debug)]
struct Config {
    web: PathBuf,
    links: PathBuf,
    out: PathBuf,
    base_url: String,
    repo: String,
    branch: String,
    /// Solo borra de links/ los enlaces vencidos y termina (lo usa la tarea programada).
    prune_only: bool,
}

/// Un enlace leído de links/<código>.url.
#[derive(Debug, Clone, PartialEq)]
struct Link {
    target: String,
    /// Vencimiento en segundos Unix (UTC), si tiene.
    expires: Option<i64>,
}

impl Link {
    fn is_expired(&self, now: i64) -> bool {
        self.expires.is_some_and(|e| now >= e)
    }
}

/// Días desde 1970-01-01 para una fecha civil (algoritmo de Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// "2026-12-13T20:00:00Z" o "2026-12-13T20:00Z" → segundos Unix. Solo UTC.
fn parse_utc(s: &str) -> Option<i64> {
    let s = s.strip_suffix('Z')?;
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-').map(|p| p.parse::<i64>().ok());
    let (y, mo, da) = (d.next()??, d.next()??, d.next()??);
    if d.next().is_some() || !(1..=12).contains(&mo) || !(1..=31).contains(&da) {
        return None;
    }
    let mut t = time.split(':').map(|p| p.parse::<i64>().ok());
    let (h, mi) = (t.next()??, t.next()??);
    let se = t.next().map_or(Some(0), |v| v)?;
    if t.next().is_some() || h > 23 || mi > 59 || se > 59 {
        return None;
    }
    Some(days_from_civil(y, mo, da) * 86_400 + h * 3600 + mi * 60 + se)
}

/// Contenido del archivo: la URL en la primera línea y, opcional, `expira=<fecha UTC>`.
fn parse_link_file(content: &str) -> Result<(String, Option<i64>), String> {
    let mut lines = content.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#'));
    let target = lines.next().ok_or("el archivo está vacío")?.to_string();
    let mut expires = None;
    for line in lines {
        match line.split_once('=') {
            Some(("expira", v)) => {
                expires = Some(parse_utc(v.trim()).ok_or(format!(
                    "fecha \"{v}\" no válida (usa el formato 2026-12-13T20:00:00Z)"
                ))?)
            }
            _ => return Err(format!("línea no reconocida: \"{line}\"")),
        }
    }
    Ok((target, expires))
}

fn now_unix() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64)
}

#[derive(Debug, PartialEq)]
enum LinkError {
    BadCode(String),
    Reserved(String),
    BadUrl(String),
    SelfLink,
}

impl fmt::Display for LinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LinkError::BadCode(c) => write!(
                f,
                "código \"{c}\" no válido: usa 1-{MAX_CODE_LEN} letras, números o guiones (sin guion al inicio ni al final)"
            ),
            LinkError::Reserved(c) => write!(f, "código \"{c}\" reservado por el sitio"),
            LinkError::BadUrl(why) => write!(f, "URL no válida: {why}"),
            LinkError::SelfLink => write!(f, "la URL apunta al mismo acortador"),
        }
    }
}

fn validate_code(code: &str) -> Result<(), LinkError> {
    let bytes = code.as_bytes();
    let ok_len = !bytes.is_empty() && bytes.len() <= MAX_CODE_LEN;
    let ok_chars = bytes.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'-');
    let ok_edges = ok_len && bytes[0] != b'-' && bytes[bytes.len() - 1] != b'-';
    if !(ok_len && ok_chars && ok_edges) {
        return Err(LinkError::BadCode(code.to_string()));
    }
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(code)) {
        return Err(LinkError::Reserved(code.to_string()));
    }
    Ok(())
}

/// Devuelve el host (sin puerto) de una URL http(s), o None.
fn host_of(url: &str) -> Option<&str> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host = authority.rsplit_once(':').map_or(authority, |(h, port)| {
        if port.chars().all(|c| c.is_ascii_digit()) { h } else { authority }
    });
    Some(host)
}

fn validate_url(url: &str, site_host: &str) -> Result<(), LinkError> {
    let bad = |why: &str| Err(LinkError::BadUrl(why.to_string()));
    if url.len() > MAX_URL_LEN {
        return bad("demasiado larga (máximo 2000 caracteres)");
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return bad("contiene espacios o caracteres de control");
    }
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return bad("solo se permiten http:// o https://");
    }
    let host = host_of(&lower).unwrap_or("");
    let authority = lower.split('/').nth(2).unwrap_or("");
    if authority.contains('@') {
        return bad("no puede incluir usuario o contraseña");
    }
    if host.is_empty() || !(host.contains('.') || host == "localhost") {
        return bad("falta el dominio");
    }
    if !site_host.is_empty() && host.eq_ignore_ascii_case(site_host) {
        return Err(LinkError::SelfLink);
    }
    Ok(())
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// Cadena JS segura para incrustar dentro de <script>.
fn js_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            _ => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Cadena JSON (RFC 8259).
fn json_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '<' => out.push_str("\\u003c"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Segundos Unix → "2026-12-13T20:00:00Z".
fn format_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Inverso de days_from_civil (Howard Hinnant).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// Lista pública de enlaces activos para la sección "Tus enlaces".
fn links_json<'a>(links: impl Iterator<Item = (&'a String, &'a Link)>) -> String {
    let items: Vec<String> = links
        .map(|(code, l)| {
            let exp = l.expires.map_or("null".to_string(), |e| json_string(&format_utc(e)));
            format!(
                "{{\"code\":{},\"url\":{},\"expires\":{}}}",
                json_string(code),
                json_string(&l.target),
                exp
            )
        })
        .collect();
    format!("[\n{}\n]\n", items.join(",\n"))
}

/// Página de redirección. Google trata el meta refresh instantáneo como una
/// redirección permanente; el canonical apunta al destino y `noindex` evita
/// que el enlace corto aparezca en los resultados.
fn redirect_html(code: &str, link: &Link) -> String {
    let target = link.target.as_str();
    let attr = escape_html(target);
    if let Some(exp) = link.expires {
        // Con vencimiento: el script revisa la hora exacta. Sin JavaScript se
        // usa el meta refresh; la tarea programada borra el enlace al vencer.
        return format!(
            "<!doctype html>\n\
<html lang=\"es\">\n\
<head>\n\
<meta charset=\"utf-8\">\n\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
<title>Redirigiendo…</title>\n\
<meta name=\"robots\" content=\"noindex, nofollow\">\n\
<meta name=\"shortener:code\" content=\"{code}\">\n\
<meta name=\"shortener:expires\" content=\"{exp}\">\n\
<link rel=\"canonical\" href=\"{attr}\">\n\
<noscript><meta http-equiv=\"refresh\" content=\"0; url={attr}\"></noscript>\n\
</head>\n\
<body style=\"font-family:system-ui,sans-serif;text-align:center;padding:2rem\">\n\
<p id=\"m\">Redirigiendo a <a href=\"{attr}\">{attr}</a></p>\n\
<script>if(Date.now()>={ms}){{document.title=\"Enlace vencido\";document.getElementById(\"m\").textContent=\"Este enlace ya venció.\";}}else{{location.replace({js});}}</script>\n\
</body>\n\
</html>\n",
            code = escape_html(code),
            ms = exp * 1000,
            js = js_string(target),
        );
    }
    format!(
        "<!doctype html>\n\
<html lang=\"es\">\n\
<head>\n\
<meta charset=\"utf-8\">\n\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
<title>Redirigiendo…</title>\n\
<meta name=\"robots\" content=\"noindex, nofollow\">\n\
<meta name=\"shortener:code\" content=\"{code}\">\n\
<link rel=\"canonical\" href=\"{attr}\">\n\
<meta http-equiv=\"refresh\" content=\"0; url={attr}\">\n\
<script>location.replace({js});</script>\n\
</head>\n\
<body>\n\
<p>Redirigiendo a <a href=\"{attr}\">{attr}</a></p>\n\
</body>\n\
</html>\n",
        code = escape_html(code),
        js = js_string(target),
    )
}

/// Lee y valida todos los enlaces. Devuelve código → URL, o la lista de errores.
fn load_links(dir: &Path, site_host: &str) -> Result<BTreeMap<String, Link>, Vec<String>> {
    let mut links = BTreeMap::new();
    let mut errors = Vec::new();
    let mut seen_lower: HashMap<String, String> = HashMap::new();

    // Git no guarda carpetas vacías: si no hay enlaces, la carpeta no existe.
    if !dir.exists() {
        return Ok(links);
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) => return Err(vec![format!("{}: {e}", dir.display())]),
    };
    let mut paths: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).collect();
    paths.sort();

    for path in paths {
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        if path.is_dir() || name.starts_with('.') || name.eq_ignore_ascii_case("README.md") {
            continue;
        }
        let Some(code) = name.strip_suffix(".url") else {
            errors.push(format!("links/{name}: la extensión debe ser .url"));
            continue;
        };
        let content = match fs::read_to_string(&path) {
            Ok(c) => c,
            Err(e) => {
                errors.push(format!("links/{name}: {e}"));
                continue;
            }
        };
        let (target, expires) = match parse_link_file(&content) {
            Ok(v) => v,
            Err(e) => {
                errors.push(format!("links/{name}: {e}"));
                continue;
            }
        };
        let result = validate_code(code).and_then(|_| validate_url(&target, site_host));
        if let Err(e) = result {
            errors.push(format!("links/{name}: {e}"));
            continue;
        }
        if let Some(prev) = seen_lower.insert(code.to_ascii_lowercase(), code.to_string()) {
            errors.push(format!(
                "links/{name}: choca con \"{prev}\" (solo cambia mayúsculas/minúsculas)"
            ));
            continue;
        }
        links.insert(code.to_string(), Link { target, expires });
    }

    if errors.is_empty() { Ok(links) } else { Err(errors) }
}

fn render_template(text: &str, cfg: &Config, base_path: &str) -> String {
    text.replace("{{BASE_URL}}", &cfg.base_url)
        .replace("{{BASE_PATH}}", base_path)
        .replace("{{REPO}}", &cfg.repo)
        .replace("{{BRANCH}}", &cfg.branch)
}

fn copy_web(src: &Path, dst: &Path, cfg: &Config, base_path: &str) -> std::io::Result<usize> {
    fs::create_dir_all(dst)?;
    let mut count = 0;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            count += copy_web(&from, &to, cfg, base_path)?;
            continue;
        }
        let ext = from.extension().and_then(|e| e.to_str()).unwrap_or("");
        if TEMPLATED_EXTENSIONS.contains(&ext) {
            let text = fs::read_to_string(&from)?;
            fs::write(&to, render_template(&text, cfg, base_path))?;
        } else {
            fs::copy(&from, &to)?;
        }
        count += 1;
    }
    Ok(count)
}

fn parse_args() -> Result<Config, String> {
    let mut cfg = Config {
        web: "web".into(),
        links: "links".into(),
        out: "_site".into(),
        base_url: std::env::var("BASE_URL")
            .unwrap_or_else(|_| "https://tian2803.github.io/url_shortener/".into()),
        repo: std::env::var("GITHUB_REPOSITORY").unwrap_or_else(|_| "Tian2803/url_shortener".into()),
        branch: std::env::var("LINKS_BRANCH").unwrap_or_else(|_| "enlaces".into()),
        prune_only: false,
    };
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or(format!("falta el valor de {flag}"));
        match flag.as_str() {
            "--web" => cfg.web = value()?.into(),
            "--links" => cfg.links = value()?.into(),
            "--out" => cfg.out = value()?.into(),
            "--base-url" => cfg.base_url = value()?,
            "--repo" => cfg.repo = value()?,
            "--branch" => cfg.branch = value()?,
            "--prune-only" => cfg.prune_only = true,
            "-h" | "--help" => {
                return Err("uso: shortener-gen [--web DIR] [--links DIR] [--out DIR] \
                            [--base-url URL] [--repo DUEÑO/REPO] [--branch RAMA] [--prune-only]"
                    .into())
            }
            other => return Err(format!("opción desconocida: {other}")),
        }
    }
    if !cfg.base_url.ends_with('/') {
        cfg.base_url.push('/');
    }
    Ok(cfg)
}

/// "/url_shortener/" a partir de "https://tian2803.github.io/url_shortener/".
fn base_path_of(base_url: &str) -> String {
    let after_scheme = base_url.split_once("://").map_or(base_url, |(_, r)| r);
    match after_scheme.find('/') {
        Some(i) => after_scheme[i..].to_string(),
        None => "/".into(),
    }
}

fn run() -> Result<(), String> {
    let cfg = parse_args()?;
    let site_host = host_of(&cfg.base_url.to_ascii_lowercase()).unwrap_or("").to_string();
    let base_path = base_path_of(&cfg.base_url);

    let links = load_links(&cfg.links, &site_host).map_err(|errs| {
        let mut msg = format!("{} enlace(s) no válidos:\n", errs.len());
        for e in errs {
            msg.push_str("  - ");
            msg.push_str(&e);
            msg.push('\n');
        }
        msg
    })?;

    let now = now_unix();

    if cfg.prune_only {
        let mut removed = 0;
        for code in links.iter().filter(|(_, l)| l.is_expired(now)).map(|(c, _)| c) {
            let path = cfg.links.join(format!("{code}.url"));
            fs::remove_file(&path).map_err(|e| format!("{}: {e}", path.display()))?;
            println!("Borrado {} (venció)", path.display());
            removed += 1;
        }
        println!("{removed} enlace(s) vencido(s) borrado(s).");
        return Ok(());
    }

    if cfg.out.exists() {
        fs::remove_dir_all(&cfg.out).map_err(|e| format!("{}: {e}", cfg.out.display()))?;
    }
    let files = copy_web(&cfg.web, &cfg.out, &cfg, &base_path)
        .map_err(|e| format!("copiando {}: {e}", cfg.web.display()))?;

    let mut expired = 0;
    for (code, link) in &links {
        if link.is_expired(now) {
            expired += 1;
            continue;
        }
        let dir = cfg.out.join(code);
        if dir.exists() {
            return Err(format!("el código \"{code}\" choca con un archivo de web/"));
        }
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(dir.join("index.html"), redirect_html(code, link)).map_err(|e| e.to_string())?;
    }
    let active = links.iter().filter(|(_, l)| !l.is_expired(now));
    fs::write(cfg.out.join("links.json"), links_json(active)).map_err(|e| e.to_string())?;
    fs::write(cfg.out.join(".nojekyll"), "").map_err(|e| e.to_string())?;

    println!(
        "Sitio generado en {}: {} archivos estáticos, {} enlaces y {} vencidos omitidos (base {}).",
        cfg.out.display(),
        files,
        links.len() - expired,
        expired,
        cfg.base_url
    );
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes() {
        for ok in ["aZ7kq3", "239087", "mi-evento", "a", "x1-y2"] {
            assert!(validate_code(ok).is_ok(), "{ok}");
        }
        for bad in ["", "-a", "a-", "con espacio", "ñandú", "a/b", "a.b", &"x".repeat(51)] {
            assert!(matches!(validate_code(bad), Err(LinkError::BadCode(_))), "{bad}");
        }
        assert_eq!(validate_code("Assets"), Err(LinkError::Reserved("Assets".into())));
    }

    #[test]
    fn urls() {
        let site = "tian2803.github.io";
        assert!(validate_url("https://ejemplo.com/a?b=1#c", site).is_ok());
        assert!(validate_url("http://localhost:8080/x", site).is_ok());
        assert!(validate_url("javascript:alert(1)", site).is_err());
        assert!(validate_url("https://user:pw@ejemplo.com", site).is_err());
        assert!(validate_url("https://ejemplo .com", site).is_err());
        assert!(validate_url("https://sinpunto", site).is_err());
        assert_eq!(
            validate_url("https://Tian2803.github.io/url_shortener/abc", site),
            Err(LinkError::SelfLink)
        );
    }

    #[test]
    fn dates() {
        assert_eq!(parse_utc("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_utc("2026-12-13T20:00:00Z"), Some(1_797_192_000));
        assert_eq!(parse_utc("2024-02-29T12:30Z"), Some(1_709_209_800));
        for bad in ["2026-12-13T20:00:00", "2026-13-01T00:00Z", "ayer", "2026-12-13 20:00Z"] {
            assert_eq!(parse_utc(bad), None, "{bad}");
        }
    }

    #[test]
    fn utc_roundtrip_and_json() {
        for s in ["1970-01-01T00:00:00Z", "2026-12-13T20:00:00Z", "2024-02-29T12:30:00Z", "2100-03-01T23:59:59Z"] {
            assert_eq!(format_utc(parse_utc(s).unwrap()), s);
        }
        let a = Link { target: "https://a.com/?q=\"x\"</".into(), expires: None };
        let b = Link { target: "https://b.com".into(), expires: Some(60) };
        let (ca, cb) = ("a".to_string(), "b".to_string());
        let json = links_json([(&ca, &a), (&cb, &b)].into_iter());
        assert!(json.contains(r#"{"code":"a","url":"https://a.com/?q=\"x\"\u003c/","expires":null}"#), "{json}");
        assert!(json.contains(r#""expires":"1970-01-01T00:01:00Z""#));
    }

    #[test]
    fn link_files() {
        assert_eq!(parse_link_file("https://a.com\n"), Ok(("https://a.com".into(), None)));
        assert_eq!(
            parse_link_file("https://a.com\nexpira=1970-01-01T00:01:00Z\n"),
            Ok(("https://a.com".into(), Some(60)))
        );
        assert!(parse_link_file("https://a.com\notra=1").is_err());
        assert!(parse_link_file("https://a.com\nexpira=mañana").is_err());
        let l = Link { target: "https://a.com".into(), expires: Some(100) };
        assert!(!l.is_expired(99) && l.is_expired(100));
        let html = redirect_html("x", &l);
        assert!(html.contains("Date.now()>=100000") && html.contains("<noscript><meta http-equiv"));
    }

    #[test]
    fn redirect_is_escaped() {
        let link = Link { target: "https://e.com/?q=\"</script><x>&y".into(), expires: None };
        let html = redirect_html("abc", &link);
        assert!(!html.contains("</script><x>"));
        assert!(html.contains("&quot;&lt;/script&gt;&lt;x&gt;&amp;y"));
        assert!(html.contains("\\u003c/script\\u003e"));
        assert!(html.contains("noindex"));
    }

    #[test]
    fn missing_links_dir_is_empty() {
        let links = load_links(Path::new("/no/existe/links"), "").unwrap();
        assert!(links.is_empty());
    }

    #[test]
    fn base_path() {
        assert_eq!(base_path_of("https://tian2803.github.io/url_shortener/"), "/url_shortener/");
        assert_eq!(base_path_of("https://ejemplo.com/"), "/");
    }
}
