use rusqlite::{
    hooks::{AuthAction, AuthContext, Authorization},
    types::Value as Sql,
    Connection,
};
use serde_json::{json, Value as V};
use std::{collections::HashMap, fs, path::PathBuf, sync::Mutex};
use tauri::State;
type ResultV<T = V> = Result<T, Box<dyn std::error::Error>>;
#[derive(Default)]
pub struct Storage {
    pub roots: Vec<PathBuf>,
    pub app: Option<PathBuf>,
    dbs: HashMap<String, Connection>,
}
fn bytes(v: &V) -> ResultV<Vec<u8>> {
    Ok(serde_json::from_value(v.clone())?)
}
fn sql_value(v: &V) -> ResultV<Sql> {
    Ok(match v {
        V::Null => Sql::Null,
        V::String(s) => Sql::Text(s.clone()),
        V::Array(_) => Sql::Blob(bytes(v)?),
        V::Number(n) => {
            if let Some(i) = n.as_i64() {
                Sql::Integer(i)
            } else {
                Sql::Real(n.as_f64().ok_or("invalid number")?)
            }
        }
        _ => Sql::Integer(v["integer"].as_str().ok_or("invalid parameter")?.parse()?),
    })
}
impl Storage {
    fn path(&self, key: &str, op: &str) -> ResultV<PathBuf> {
        // The shared rules database (plan 8b) lives in the app's data folder, not in a world.
        if let Some(name) = key.strip_prefix("app/") {
            if name != "rules.sqlite" {
                return Err("invalid app path".into());
            }
            let dir = self.app.as_ref().ok_or("app data unavailable")?;
            fs::create_dir_all(dir)?;
            return Ok(dir.join(name));
        }
        let mut parts = key.split('/');
        let mut path = self
            .roots
            .get(parts.next().unwrap().parse::<usize>()?)
            .ok_or("choose a folder")?
            .clone();
        let folder = parts.next().ok_or("missing folder")?;
        // Outside .worldstack only allow the mirror's two-level files and atomic writes.
        if folder != ".worldstack" {
            let mut rest = parts.clone();
            let allowed = match (rest.next(), rest.next()) {
                (None, None) => matches!(op, "exists" | "mkdir" | "readdir"),
                (Some(name), None) => {
                    let file = name.strip_suffix(".tmp").unwrap_or(name);
                    let valid = if folder == "_types" {
                        file.ends_with(".yaml")
                    } else {
                        file.ends_with(".md") || file.ends_with(".map.json")
                    };
                    valid && if name == file {
                        matches!(op, "exists" | "readFile" | "remove" | "mirrorTarget")
                    } else {
                        matches!(op, "writeFile" | "rename")
                    }
                }
                _ => false,
            };
            if !allowed || folder.starts_with('.') {
                return Err("outside world".into());
            }
        }
        for part in std::iter::once(folder).chain(parts) {
            if part.is_empty() || part == "." || part == ".." || part.contains(['\\', ':']) {
                return Err("invalid world path".into());
            }
            path.push(part);
            match path.symlink_metadata() {
                Ok(m) if m.is_symlink() => return Err("linked path".into()),
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        Ok(path)
    }
    fn call(&mut self, op: &str, key: &str, args: &[V]) -> ResultV {
        let path = self.path(key, op)?;
        let first = args.first().unwrap_or(&V::Null);
        let text = first.as_str().unwrap_or_default();
        match op {
            "mkdir" => fs::create_dir_all(path)?,
            "exists" => return Ok(json!(path.try_exists()?)),
            "size" => return Ok(json!(path.metadata()?.len())),
            "readdir" => {
                return Ok(json!(fs::read_dir(path)?
                    .map(|e| e.map(|e| e.file_name().to_string_lossy().to_string()))
                    .collect::<Result<Vec<_>, _>>()?))
            }
            "readFile" => return Ok(json!(fs::read(path)?)),
            "writeFile" => fs::write(path, bytes(first)?)?,
            "copyFile" => {
                fs::copy(path, self.path(text, "copyFile")?)?;
            }
            "rename" => {
                let target = if key.split('/').nth(1) == Some(".worldstack") {
                    self.path(text, "internal")?
                } else {
                    if key.strip_suffix(".tmp") != Some(text) {
                        return Err("invalid mirror rename".into());
                    }
                    self.path(text, "mirrorTarget")?
                };
                fs::rename(path, target)?;
            }
            "remove" => {
                if path.try_exists()? {
                    if path.is_dir() && key.split('/').nth(1) == Some(".worldstack") {
                        fs::remove_dir_all(path)?
                    } else {
                        fs::remove_file(path)?
                    }
                }
            }
            "open" => {
                if self.dbs.contains_key(key) || !(key.ends_with("/.worldstack/world.sqlite") || key == "app/rules.sqlite") {
                    return Err("already open or invalid database".into());
                }
                let db = Connection::open(path)?;
                db.busy_timeout(std::time::Duration::ZERO)?;
                db.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
                    AuthAction::Attach { .. } => Authorization::Deny,
                    _ => Authorization::Allow,
                }));
                self.dbs.insert(key.into(), db);
            }
            "close" => {
                self.dbs.remove(key);
            }
            _ => {
                let db = self.dbs.get(key).ok_or("database closed")?;
                if op == "exec" {
                    if let Some(target) = text
                        .strip_prefix("VACUUM INTO '")
                        .and_then(|s| s.strip_suffix('\''))
                    {
                        let dest = self.path(target, "internal")?;
                        if dest.parent() != Some(&path.parent().unwrap().join("snapshots")) {
                            return Err("invalid snapshot".into());
                        }
                        let name = dest.to_str().ok_or("invalid path")?;
                        // SQLite authorizes VACUUM as an ATTACH. Only allow the checked snapshot destination.
                        let allowed = name.to_owned();
                        db.authorizer(Some(move |ctx: AuthContext<'_>| match ctx.action {
                            AuthAction::Attach { filename } if filename != allowed => {
                                Authorization::Deny
                            }
                            _ => Authorization::Allow,
                        }));
                        let result = db.execute("VACUUM INTO ?1", [name]);
                        db.authorizer(Some(|ctx: AuthContext<'_>| match ctx.action {
                            AuthAction::Attach { .. } => Authorization::Deny,
                            _ => Authorization::Allow,
                        }));
                        result?;
                    } else {
                        db.execute_batch(text)?
                    }
                } else {
                    let params = args
                        .get(1)
                        .and_then(V::as_array)
                        .into_iter()
                        .flatten()
                        .map(sql_value)
                        .collect::<ResultV<Vec<_>>>()?;
                    let mut stmt = db.prepare(text)?;
                    let mut rows = stmt.query(rusqlite::params_from_iter(params))?;
                    let mut out = vec![];
                    while let Some(row) = rows.next()? {
                        let mut item = json!({});
                        for (i, col) in row.as_ref().column_names().iter().enumerate() {
                            item[*col] = match row.get(i)? {
                                Sql::Null => V::Null,
                                Sql::Blob(b) => json!(b),
                                Sql::Text(s) => json!(s),
                                Sql::Real(n) => json!(n),
                                Sql::Integer(n) if n.unsigned_abs() > 9007199254740991 => {
                                    json!({"integer":n.to_string()})
                                }
                                Sql::Integer(n) => json!(n),
                            }
                        }
                        out.push(item)
                    }
                    return Ok(json!(out));
                }
            }
        }
        Ok(V::Null)
    }
}
#[tauri::command]
pub async fn storage(
    state: State<'_, Mutex<Storage>>,
    op: String,
    key: String,
    args: Vec<V>,
) -> Result<V, String> {
    state
        .lock()
        .unwrap()
        .call(&op, &key, &args)
        .map_err(|e| e.to_string())
}
#[test]
fn persistence_and_locking() -> ResultV<()> {
    let root = std::env::temp_dir().join(format!("worldstack-{}", std::process::id()));
    fs::create_dir(&root)?;
    let mut s = Storage {
        roots: vec![root.clone(), root.clone()],
        ..Default::default()
    };
    let key = "0/.worldstack/world.sqlite";
    let other = "1/.worldstack/world.sqlite";
    // The shared rules database opens from the app folder; nothing else there does.
    s.app = Some(root.join("app"));
    s.call("open", "app/rules.sqlite", &[])?;
    s.call("exec", "app/rules.sqlite", &[json!("CREATE TABLE t(a); CREATE VIRTUAL TABLE f USING fts5(b)")])?;
    s.call("close", "app/rules.sqlite", &[])?;
    assert!(s.call("open", "app/other.sqlite", &[]).is_err());
    assert!(s.path("0/.worldstack/../other", "exists").is_err());
    s.call("mkdir", "0/Map", &[])?;
    let sidecar = "0/Map/Coast.map.json";
    let tmp = format!("{sidecar}.tmp");
    s.call("writeFile", &tmp, &[json!([123, 125])])?;
    assert!(s.call("rename", &tmp, &[json!("0/Map/Other.md")]).is_err());
    s.call("rename", &tmp, &[json!(sidecar)])?;
    assert_eq!(s.call("readFile", sidecar, &[])?, json!([123, 125]));
    assert!(s.call("remove", "0/Map", &[]).is_err());
    assert!(s.path("0/Other/dir/x.md", "readFile").is_err());
    assert!(s.path("0/Map/x.sqlite", "readFile").is_err());
    s.call("mkdir", "0/.worldstack/snapshots", &[])?;
    s.call("open", key, &[])?;
    s.call("exec",key,&[json!("PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; CREATE VIRTUAL TABLE search USING fts5(name); CREATE TABLE edits(data BLOB,n INTEGER); BEGIN")])?;
    s.call(
        "run",
        key,
        &[
            json!("INSERT INTO edits VALUES(?,?)"),
            json!([[0,255],{"integer":"9223372036854775807"}]),
        ],
    )?;
    s.call("exec", key, &[json!("COMMIT")])?;
    s.call("open", other, &[])?;
    assert!(s
        .call("all", other, &[json!("SELECT * FROM edits")])
        .is_err());
    s.call("close", other, &[])?;
    s.call(
        "exec",
        key,
        &[json!("VACUUM INTO '0/.worldstack/snapshots/copy.sqlite'")],
    )?;
    assert!(s
        .call("exec", key, &[json!("ATTACH 'other.db' AS other")])
        .is_err());
    s.call("close", key, &[])?;
    s.call("open", key, &[])?;
    assert_eq!(
        s.call("all", key, &[json!("SELECT * FROM edits")])?,
        json!([{"data":[0,255],"n":{"integer":"9223372036854775807"}}])
    );
    s.call("close", key, &[])?;
    fs::remove_dir_all(root)?;
    Ok(())
}
