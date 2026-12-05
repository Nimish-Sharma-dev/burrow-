// Link previews for chat. Runs on the sender's computer only: the relay server never visits links,
// and the person who receives a message never fetches anything. Private network addresses are refused.
use base64::Engine;
use serde::Serialize;
use std::io::Read;
use std::net::{IpAddr, ToSocketAddrs};
use std::time::Duration;

const MAX_HTML: u64 = 600 * 1024;
const MAX_IMAGE: u64 = 1500 * 1024;
const UA: &str = "Mozilla/5.0 (compatible; BurrowLinkPreview/1.0)";

#[derive(Serialize, Default, Debug)]
pub struct Preview {
    pub url: String,
    pub title: String,
    pub description: String,
    pub site: String,
    pub image_mime: Option<String>,
    pub image_base64: Option<String>,
}

fn is_private(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            v.is_loopback() || v.is_private() || v.is_link_local() || v.is_unspecified() || v.is_broadcast()
                || (o[0] == 100 && (64..128).contains(&o[1])) // carrier-grade NAT
                || o[0] == 0
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            v.is_loopback() || v.is_unspecified() || (s[0] & 0xfe00) == 0xfc00 || (s[0] & 0xffc0) == 0xfe80
                || v.to_ipv4_mapped().map(|m| is_private(&IpAddr::V4(m))).unwrap_or(false)
        }
    }
}

fn split_url(url: &str) -> Option<(String, String, u16, String)> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" { return None; }
    let end = rest.find(|c| c == '/' || c == '?' || c == '#').unwrap_or(rest.len());
    let authority = &rest[..end];
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() && !h.contains(']') => (h.to_string(), p.parse().ok()?),
        _ => (authority.to_string(), if scheme == "https" { 443 } else { 80 }),
    };
    if host.is_empty() { return None; }
    Some((scheme, host.trim_matches(|c| c == '[' || c == ']').to_string(), port, rest[end..].to_string()))
}

fn check_host(host: &str, port: u16, allow_private: bool) -> Result<(), String> {
    if allow_private { return Ok(()); }
    let addrs: Vec<_> = (host, port).to_socket_addrs().map_err(|_| "Could not find that site".to_string())?.collect();
    if addrs.is_empty() { return Err("Could not find that site".into()); }
    if addrs.iter().any(|a| is_private(&a.ip())) { return Err("Links to private network addresses are not previewed".into()); }
    Ok(())
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(6)).user_agent(UA).build()
}

/// GET with manual redirects so every hop is checked against the private-address rule.
fn get(url: &str, accept: &str, limit: u64, allow_private: bool) -> Result<(String, String, Vec<u8>), String> {
    let mut cur = url.to_string();
    for _ in 0..4 {
        let (_, host, port, _) = split_url(&cur).ok_or("Not a web link")?;
        check_host(&host, port, allow_private)?;
        let resp = match agent().get(&cur).set("Accept", accept).call() {
            Ok(r) => r,
            Err(ureq::Error::Status(code, r)) if (300..400).contains(&code) => r,
            Err(ureq::Error::Status(code, _)) => return Err(format!("The site answered {}", code)),
            Err(_) => return Err("Could not reach that site".into()),
        };
        if (300..400).contains(&resp.status()) {
            let loc = resp.header("Location").ok_or("Bad redirect")?.to_string();
            cur = resolve(&cur, &loc);
            continue;
        }
        let ctype = resp.header("Content-Type").unwrap_or("").to_ascii_lowercase();
        let mut buf = Vec::new();
        resp.into_reader().take(limit).read_to_end(&mut buf).map_err(|_| "Could not read the page".to_string())?;
        return Ok((cur, ctype, buf));
    }
    Err("Too many redirects".into())
}

fn resolve(base: &str, href: &str) -> String {
    let href = href.trim();
    if href.starts_with("http://") || href.starts_with("https://") { return href.to_string(); }
    let (scheme, host, port, path) = match split_url(base) { Some(x) => x, None => return href.to_string() };
    let default = if scheme == "https" { 443 } else { 80 };
    let origin = if port == default { format!("{}://{}", scheme, host) } else { format!("{}://{}:{}", scheme, host, port) };
    if let Some(rest) = href.strip_prefix("//") { return format!("{}://{}", scheme, rest); }
    if href.starts_with('/') { return format!("{}{}", origin, href); }
    let dir = path.split(|c| c == '?' || c == '#').next().unwrap_or("/");
    let dir = &dir[..dir.rfind('/').map(|i| i + 1).unwrap_or(0)];
    format!("{}{}{}", origin, if dir.is_empty() { "/" } else { dir }, href)
}

fn unescape(s: &str) -> String {
    s.replace("&amp;", "&").replace("&quot;", "\"").replace("&#39;", "'").replace("&#x27;", "'").replace("&apos;", "'")
        .replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ")
}

/// Reads attributes of one tag, handling single, double and missing quotes.
fn attrs(tag: &str) -> Vec<(String, String)> {
    let b = tag.as_bytes();
    let mut out = Vec::new();
    let mut i = tag.find(|c: char| c.is_whitespace()).unwrap_or(tag.len());
    while i < b.len() {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') { i += 1; }
        let s = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'=' && b[i] != b'/' { i += 1; }
        if s == i { break; }
        let name = tag[s..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() { i += 1; }
        let mut val = String::new();
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() { i += 1; }
            if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                let q = b[i]; i += 1; let vs = i;
                while i < b.len() && b[i] != q { i += 1; }
                val = tag[vs..i.min(b.len())].to_string();
                i += 1;
            } else {
                let vs = i;
                while i < b.len() && !b[i].is_ascii_whitespace() { i += 1; }
                val = tag[vs..i].to_string();
            }
        }
        out.push((name, unescape(&val)));
    }
    out
}

pub struct Meta { pub title: String, pub description: String, pub site: String, pub image: String }

pub fn parse_html(html: &str) -> Meta {
    let lower = html.to_ascii_lowercase();
    let mut m = Meta { title: String::new(), description: String::new(), site: String::new(), image: String::new() };
    let (mut og_title, mut tw_title, mut og_desc, mut desc, mut og_img, mut tw_img) = (String::new(), String::new(), String::new(), String::new(), String::new(), String::new());
    let head_end = lower.find("</head>").unwrap_or(lower.len());
    let mut pos = 0;
    while let Some(i) = lower[pos..head_end].find("<meta") {
        let start = pos + i;
        let end = match lower[start..head_end].find('>') { Some(e) => start + e, None => break };
        let a = attrs(&html[start + 1..end]);
        let get = |k: &str| a.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).unwrap_or_default();
        let key = { let p = get("property"); if p.is_empty() { get("name") } else { p } }.to_ascii_lowercase();
        let content = get("content");
        match key.as_str() {
            "og:title" => og_title = content, "twitter:title" => tw_title = content,
            "og:description" => og_desc = content, "description" | "twitter:description" => if desc.is_empty() { desc = content },
            "og:image" | "og:image:url" => if og_img.is_empty() { og_img = content }, "twitter:image" => tw_img = content,
            "og:site_name" => m.site = content,
            _ => {}
        }
        pos = end;
    }
    let tag_title = lower.find("<title").and_then(|i| {
        let gt = lower[i..].find('>')? + i + 1;
        let end = lower[gt..].find("</title>")? + gt;
        Some(unescape(html[gt..end].trim()))
    }).unwrap_or_default();
    m.title = [og_title, tw_title, tag_title].into_iter().find(|s| !s.trim().is_empty()).unwrap_or_default();
    m.description = [og_desc, desc].into_iter().find(|s| !s.trim().is_empty()).unwrap_or_default();
    m.image = [og_img, tw_img].into_iter().find(|s| !s.trim().is_empty()).unwrap_or_default();
    let clip = |s: &str, n: usize| -> String { let t = s.split_whitespace().collect::<Vec<_>>().join(" "); t.chars().take(n).collect() };
    m.title = clip(&m.title, 140); m.description = clip(&m.description, 280); m.site = clip(&m.site, 60);
    m
}

pub fn fetch_preview(url: &str, allow_private: bool) -> Result<Preview, String> {
    let (final_url, ctype, body) = get(url, "text/html,application/xhtml+xml", MAX_HTML, allow_private)?;
    if !ctype.is_empty() && !ctype.contains("html") && !ctype.contains("xml") { return Err("That link is not a web page".into()); }
    let html = String::from_utf8_lossy(&body).to_string();
    let m = parse_html(&html);
    let host = split_url(&final_url).map(|x| x.1).unwrap_or_default();
    let mut p = Preview { url: url.to_string(), title: m.title, description: m.description, site: if m.site.is_empty() { host.trim_start_matches("www.").to_string() } else { m.site }, ..Default::default() };
    if p.title.is_empty() && p.description.is_empty() { return Err("No preview available for this link".into()); }
    if !m.image.is_empty() {
        let img_url = resolve(&final_url, &m.image);
        if let Ok((_, t, bytes)) = get(&img_url, "image/*", MAX_IMAGE, allow_private) {
            if t.starts_with("image/") && !bytes.is_empty() && (bytes.len() as u64) < MAX_IMAGE {
                p.image_mime = Some(t.split(';').next().unwrap_or("image/jpeg").to_string());
                p.image_base64 = Some(base64::engine::general_purpose::STANDARD.encode(bytes));
            }
        }
    }
    Ok(p)
}
