mod agents; mod json; mod logs; mod py; mod saved; mod views; mod words;
use std::{io::{BufRead, BufReader, Read, Write}, net::{TcpListener, TcpStream}, path::PathBuf, sync::Arc};
use views::*;

fn unquote(s: &str) -> String {
    let b = s.as_bytes();
    let (mut o, mut i) = (vec![], 0);
    while i < b.len() {
        if b[i] == b'%' { if let Some(v) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()) { o.push(v); i += 3; continue; } }
        o.push(if b[i] == b'+' { b' ' } else { b[i] }); i += 1;
    }
    String::from_utf8_lossy(&o).into_owned()
}

fn serve(app: &App, c: TcpStream) -> std::io::Result<()> {
    c.set_nodelay(true)?;
    let mut w = c.try_clone()?;
    let mut r = BufReader::new(c);
    loop {
        let mut line = String::new();
        if r.by_ref().take(65536).read_line(&mut line)? == 0 { return Ok(()); }
        let mut it = line.split_whitespace();
        let (method, target) = (it.next().unwrap_or("").to_string(), it.next().unwrap_or("").to_string());
        let (mut host, mut plugin, mut close) = (String::new(), false, line.contains("HTTP/1.0"));
        loop {
            let mut h = String::new();
            if r.by_ref().take(65536).read_line(&mut h)? <= 2 { break; }
            let Some((k, v)) = h.split_once(':') else { continue };
            let v = v.trim();
            match &*k.to_ascii_lowercase() { "host" => host = v.to_ascii_lowercase(), "x-team-kit-plugin" => plugin = v == "1", "connection" => close |= v.eq_ignore_ascii_case("close"), _ => {} }
        }
        let (path, query) = target.split_once('?').unwrap_or((&target, ""));
        let q = |k: &str| query.split('&').filter_map(|p| p.split_once('=')).find(|p| p.0 == k && !p.1.is_empty()).map(|p| unquote(p.1));
        let num = |k: &str| q(k).filter(|v| v.bytes().all(|c| c.is_ascii_digit() || c == b'.')).and_then(|v| v.parse::<f64>().ok());
        let sid = q("id").unwrap_or_else(|| app.default.clone());
        let local = [format!("127.0.0.1:{}", app.port), format!("localhost:{}", app.port)].contains(&host);
        let (mut status, mut ctype, mut body) = ("200 OK", "application/json", vec![]);
        match path {
            _ if !local => status = "403 Forbidden",
            _ if method != "GET" => status = "404 Not Found",
            "/" => { ctype = "text/html"; body = std::fs::read_to_string(app.root.join("orgchart.html"))?.replace("{{TOKEN}}", &app.token).into_bytes(); }
            "/api/whoami" => { let mut j = json::O::new(&mut body); j.s("app", b"team-kit-orgchart"); j.s("session", app.default.as_bytes()); j.i("pid", std::process::id() as i64); j.os("token", plugin.then_some(app.token.as_bytes())); j.end(); }
            "/api/sessions" => body = sessions_view(app),
            "/api/session" => body = session_view(app, &sid),
            "/api/timeline" => body = timeline_view(app, &sid, q("window").and_then(|v| v.parse::<f64>().ok()).map_or(3600, |v| v.max(0.0) as i64), q("before").and_then(|v| v.parse().ok())),
            "/api/conversation" => body = conversation_view(app, &sid, &q("agent").unwrap_or("lead".into()), num("after"), num("before")),
            "/api/usage" => body = usage_view(app, &sid),
            _ => status = "404 Not Found",
        }
        let head = format!("HTTP/1.1 {status}\r\nContent-Type: {ctype}; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: frame-ancestors 'none'\r\nX-Frame-Options: DENY\r\n{}\r\n", body.len(), if close { "Connection: close\r\n" } else { "" });
        let mut all = head.into_bytes(); all.extend(body);
        w.write_all(&all)?;
        if close { return Ok(()); }
    }
}

fn main() {
    let mut a: Vec<String> = std::env::args().skip(1).collect();
    let mut opt = |k: &str| a.iter().position(|x| x == k).map(|i| { a.remove(i); a.remove(i) });
    let port: u16 = opt("--port").and_then(|p| p.parse().ok()).unwrap_or(8765);
    let root = PathBuf::from(opt("--root").unwrap_or(".".into()));
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let projects = std::env::var("TEAM_CHART_PROJECTS").map_or(home.join(".claude/projects"), PathBuf::from);
    let mut app = App { projects, home, root, default: String::new(), token: "slice".into(), port, logs: Default::default(), talks: Default::default(), metas: Default::default(), fresh: Default::default() };
    app.default = a.first().cloned().or_else(|| app.sessions().first().map(|s| s.id.clone())).unwrap_or_default();
    let l = TcpListener::bind(("127.0.0.1", port)).expect("port");
    println!("Org chart for session {}: http://127.0.0.1:{port}/?id={}", app.default, app.default);
    let app = Arc::new(app);
    { let app = app.clone(); app.load(); std::thread::spawn(move || loop { std::thread::sleep(std::time::Duration::from_secs(2)); app.save(4 << 20); }); }
    for c in l.incoming().flatten() { let app = app.clone(); std::thread::spawn(move || { let _ = serve(&app, c); }); }
}
