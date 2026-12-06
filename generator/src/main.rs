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
    /// Hash PBKDF2 del código de acceso (vacío = formulario sin bloqueo).
    access_hash: String,
    access_salt: String,
    access_iter: String,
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

/// Página de redirección. Google trata el meta refresh instantáneo como una
/// redirección permanente; el canonical apunta al destino y `noindex` evita
/// que el enlace corto aparezca en los resultados.
fn redirect_html(code: &str, target: &str) -> String {
    let attr = escape_html(target);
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
fn load_links(dir: &Path, site_host: &str) -> Result<BTreeMap<String, String>, Vec<String>> {
    let mut links = BTreeMap::new();
    let mut errors = Vec::new();
    let mut seen_lower: HashMap<String, String> = HashMap::new();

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
        let target = content.trim();
        let result = validate_code(code).and_then(|_| validate_url(target, site_host));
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
        links.insert(code.to_string(), target.to_string());
    }

    if errors.is_empty() { Ok(links) } else { Err(errors) }
}

fn render_template(text: &str, cfg: &Config, base_path: &str) -> String {
    text.replace("{{BASE_URL}}", &cfg.base_url)
        .replace("{{BASE_PATH}}", base_path)
        .replace("{{REPO}}", &cfg.repo)
        .replace("{{BRANCH}}", &cfg.branch)
        .replace("{{ACCESS_HASH}}", &cfg.access_hash)
        .replace("{{ACCESS_SALT}}", &cfg.access_salt)
        .replace("{{ACCESS_ITER}}", &cfg.access_iter)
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
        branch: std::env::var("LINKS_BRANCH").unwrap_or_else(|_| "dev-sebas".into()),
        access_hash: std::env::var("ACCESS_HASH").unwrap_or_default(),
        access_salt: std::env::var("ACCESS_SALT").unwrap_or_default(),
        access_iter: std::env::var("ACCESS_ITER").unwrap_or_else(|_| "600000".into()),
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
            "-h" | "--help" => {
                return Err("uso: shortener-gen [--web DIR] [--links DIR] [--out DIR] \
                            [--base-url URL] [--repo DUEÑO/REPO] [--branch RAMA]"
                    .into())
            }
            other => return Err(format!("opción desconocida: {other}")),
        }
    }
    let hex = |v: &str| v.chars().all(|c| c.is_ascii_hexdigit());
    if !hex(&cfg.access_hash) || !hex(&cfg.access_salt) || !cfg.access_iter.chars().all(|c| c.is_ascii_digit()) {
        return Err("ACCESS_HASH/ACCESS_SALT deben ser hexadecimales y ACCESS_ITER un número".into());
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

    if cfg.out.exists() {
        fs::remove_dir_all(&cfg.out).map_err(|e| format!("{}: {e}", cfg.out.display()))?;
    }
    let files = copy_web(&cfg.web, &cfg.out, &cfg, &base_path)
        .map_err(|e| format!("copiando {}: {e}", cfg.web.display()))?;

    for (code, target) in &links {
        let dir = cfg.out.join(code);
        if dir.exists() {
            return Err(format!("el código \"{code}\" choca con un archivo de web/"));
        }
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(dir.join("index.html"), redirect_html(code, target)).map_err(|e| e.to_string())?;
    }
    fs::write(cfg.out.join(".nojekyll"), "").map_err(|e| e.to_string())?;

    println!(
        "Sitio generado en {}: {} archivos estáticos y {} enlaces (base {}, código de acceso: {}).",
        cfg.out.display(),
        files,
        links.len(),
        cfg.base_url,
        if cfg.access_hash.is_empty() { "no" } else { "sí" }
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
    fn redirect_is_escaped() {
        let html = redirect_html("abc", "https://e.com/?q=\"</script><x>&y");
        assert!(!html.contains("</script><x>"));
        assert!(html.contains("&quot;&lt;/script&gt;&lt;x&gt;&amp;y"));
        assert!(html.contains("\\u003c/script\\u003e"));
        assert!(html.contains("noindex"));
    }

    #[test]
    fn base_path() {
        assert_eq!(base_path_of("https://tian2803.github.io/url_shortener/"), "/url_shortener/");
        assert_eq!(base_path_of("https://ejemplo.com/"), "/");
    }
}
