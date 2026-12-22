//! EasyScholar Open API proxy with 30-day local disk cache.
//!
//! Secret keys stay exclusively in `{state}/easyscholar.json` and are only ever
//! sent to `https://www.easyscholar.cc/open/getPublicationRank` (or an explicit
//! loopback test endpoint via `FOLIO_EASYSCHOLAR_BASE`).

use axum::{Json, extract::State};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::PathBuf,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::{App, Result, atomic, bad};

const DEFAULT_BASE: &str = "https://www.easyscholar.cc";
const CACHE_TTL_SECS: u64 = 30 * 24 * 60 * 60;
const MAX_BATCH_VENUES: usize = 30;
const ALLOWED_METRICS: &[&str] = &["ccf", "sciUp", "sci", "jcr", "sciif", "ei", "pku", "cssci"];

#[derive(Debug, Clone, Serialize, Deserialize)]
struct StoredConfig {
    #[serde(default)]
    secret_key: String,
    #[serde(default = "default_enabled")]
    enabled: bool,
    #[serde(default = "default_metrics")]
    metrics: Vec<String>,
}

fn default_enabled() -> bool {
    true
}

fn default_metrics() -> Vec<String> {
    vec!["ccf".into(), "sciUp".into(), "jcr".into(), "sciif".into()]
}

impl Default for StoredConfig {
    fn default() -> Self {
        Self {
            secret_key: String::new(),
            enabled: false,
            metrics: default_metrics(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CachedRank {
    pub query: String,
    pub found: bool,
    pub fetched_at: u64,
    #[serde(default)]
    pub official: HashMap<String, String>,
    #[serde(default)]
    pub custom: Vec<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct RankCacheFile {
    #[serde(default)]
    items: HashMap<String, CachedRank>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConfigUpdate {
    secret_key: Option<String>,
    #[serde(default)]
    clear_key: bool,
    enabled: Option<bool>,
    metrics: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LookupRequest {
    #[serde(default)]
    venues: Vec<String>,
    #[serde(default)]
    force: bool,
    #[serde(default)]
    cache_only: bool,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn config_path(app: &App) -> PathBuf {
    app.state.join("easyscholar.json")
}

fn cache_path(app: &App) -> PathBuf {
    app.state.join("easyscholar-cache.json")
}

fn read_config(app: &App) -> StoredConfig {
    fs::read_to_string(config_path(app))
        .ok()
        .and_then(|s| serde_json::from_str::<StoredConfig>(&s).ok())
        .unwrap_or_default()
}

fn save_config(app: &App, cfg: &StoredConfig) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(cfg).map_err(|_| bad("无法序列化 EasyScholar 配置"))?;
    atomic(&config_path(app), &bytes)
}

fn read_cache(app: &App) -> RankCacheFile {
    fs::read_to_string(cache_path(app))
        .ok()
        .and_then(|s| serde_json::from_str::<RankCacheFile>(&s).ok())
        .unwrap_or_default()
}

fn save_cache(app: &App, cache: &RankCacheFile) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(cache).map_err(|_| bad("无法序列化期刊指标缓存"))?;
    atomic(&cache_path(app), &bytes)
}

fn normalize_metrics(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for item in raw {
        if ALLOWED_METRICS.contains(&item.as_str()) && !out.contains(&item) {
            out.push(item);
        }
    }
    if out.is_empty() {
        default_metrics()
    } else {
        out
    }
}

fn validated_endpoint_base() -> Result<String> {
    if let Ok(raw) = env::var("FOLIO_EASYSCHOLAR_BASE") {
        let trimmed = raw.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            let parsed =
                reqwest::Url::parse(trimmed).map_err(|_| bad("EasyScholar 端点地址格式无效"))?;
            let host = parsed.host_str().unwrap_or_default();
            let is_loopback =
                parsed.scheme() == "http" && matches!(host, "127.0.0.1" | "localhost");
            let is_official = parsed.scheme() == "https" && host == "www.easyscholar.cc";
            if !is_loopback && !is_official {
                return Err(bad("EasyScholar 密钥仅允许发送至官方域名或本机测试端点"));
            }
            return Ok(trimmed.to_owned());
        }
    }
    Ok(DEFAULT_BASE.to_owned())
}

fn parse_easyscholar_response(query: &str, body: &Value, fetched_at: u64) -> Result<CachedRank> {
    let code = body["code"].as_i64().unwrap_or(-1);
    if code != 200 {
        let msg = body["msg"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("EasyScholar 返回异常，请检查 SecretKey 或当日查询额度");
        return Err(bad(msg));
    }

    let mut official = HashMap::new();
    if let Some(map) = body["data"]["officialRank"]["all"].as_object() {
        for (k, v) in map {
            let val = match v {
                Value::String(s) => s.trim().to_owned(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            if !val.is_empty() && val != "null" && val != "-" {
                official.insert(k.clone(), val);
            }
        }
    }

    let mut custom = Vec::new();
    if let Some(arr) = body["data"]["customRank"]["rank"].as_array() {
        for item in arr {
            if let Some(s) = item.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    custom.push(t.to_owned());
                }
            }
        }
    }

    let found = !official.is_empty() || !custom.is_empty();
    Ok(CachedRank {
        query: query.to_owned(),
        found,
        fetched_at,
        official,
        custom,
    })
}

fn public_config(cfg: &StoredConfig, cached_count: usize) -> Value {
    json!({
        "configured": !cfg.secret_key.is_empty(),
        "enabled": cfg.enabled && !cfg.secret_key.is_empty(),
        "metrics": normalize_metrics(cfg.metrics.clone()),
        "cachedCount": cached_count,
    })
}

pub(crate) async fn get_config(State(app): State<App>) -> Result<Json<Value>> {
    let cfg = read_config(&app);
    let cache = read_cache(&app);
    Ok(Json(public_config(&cfg, cache.items.len())))
}

pub(crate) async fn set_config(
    State(app): State<App>,
    Json(req): Json<ConfigUpdate>,
) -> Result<Json<Value>> {
    let mut cfg = read_config(&app);
    if req.clear_key {
        cfg.secret_key.clear();
        cfg.enabled = false;
    } else if let Some(key) = req.secret_key {
        let trimmed = key.trim();
        if trimmed.len() > 256 {
            return Err(bad("EasyScholar SecretKey 长度超出限制"));
        }
        if !trimmed.is_empty() {
            cfg.secret_key = trimmed.to_owned();
            if req.enabled.is_none() {
                cfg.enabled = true;
            }
        }
    }
    if let Some(enabled) = req.enabled {
        cfg.enabled = enabled;
    }
    if let Some(metrics) = req.metrics {
        cfg.metrics = normalize_metrics(metrics);
    }
    save_config(&app, &cfg)?;
    let cache = read_cache(&app);
    Ok(Json(public_config(&cfg, cache.items.len())))
}

pub(crate) async fn lookup(
    State(app): State<App>,
    Json(req): Json<LookupRequest>,
) -> Result<Json<Value>> {
    let mut seen = HashSet::new();
    let mut venues = Vec::new();
    for raw in req.venues {
        let clean = raw.trim();
        if clean.is_empty() || clean.len() > 240 {
            continue;
        }
        let key = clean.to_lowercase();
        if seen.insert(key) {
            venues.push(clean.to_owned());
            if venues.len() >= MAX_BATCH_VENUES {
                break;
            }
        }
    }

    let now = now_secs();
    let mut cache = read_cache(&app);
    let mut items = HashMap::new();
    let mut misses = Vec::new();

    for venue in &venues {
        let key = venue.to_lowercase();
        let fresh = cache
            .items
            .get(&key)
            .filter(|entry| !req.force && now.saturating_sub(entry.fetched_at) < CACHE_TTL_SECS);
        if let Some(entry) = fresh {
            items.insert(key, entry.clone());
        } else {
            misses.push(venue.clone());
        }
    }

    if req.cache_only || misses.is_empty() {
        return Ok(Json(json!({ "items": items, "errors": [] })));
    }

    let cfg = read_config(&app);
    if !cfg.enabled || cfg.secret_key.is_empty() {
        return Ok(Json(json!({
            "items": items,
            "errors": [],
        })));
    }

    let base = validated_endpoint_base()?;
    let mut errors = Vec::new();
    let mut cache_dirty = false;

    for (idx, venue) in misses.iter().enumerate() {
        if idx > 0 {
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
        let mut url = match reqwest::Url::parse(&format!("{base}/open/getPublicationRank")) {
            Ok(u) => u,
            Err(_) => {
                errors.push(format!("{venue}: 无效的请求地址"));
                continue;
            }
        };
        url.query_pairs_mut()
            .append_pair("secretKey", &cfg.secret_key)
            .append_pair("publicationName", venue);

        let response = match app
            .http
            .get(url)
            .timeout(Duration::from_secs(15))
            .send()
            .await
        {
            Ok(r) => r,
            Err(_) => {
                errors.push(format!("{venue}: 无法连接 EasyScholar 服务"));
                continue;
            }
        };
        if !response.status().is_success() {
            errors.push(format!(
                "{venue}: EasyScholar HTTP {}",
                response.status().as_u16()
            ));
            continue;
        }
        let body: Value = match response.json().await {
            Ok(v) => v,
            Err(_) => {
                errors.push(format!("{venue}: EasyScholar 响应解析失败"));
                continue;
            }
        };
        match parse_easyscholar_response(venue, &body, now_secs()) {
            Ok(rank) => {
                let key = venue.to_lowercase();
                items.insert(key.clone(), rank.clone());
                cache.items.insert(key, rank);
                cache_dirty = true;
            }
            Err(e) => {
                errors.push(format!("{venue}: {}", e.1));
            }
        }
    }

    if cache_dirty {
        let _ = save_cache(&app, &cache);
    }

    Ok(Json(json!({
        "items": items,
        "errors": errors,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_official_and_custom_rank_payload() {
        let payload = json!({
            "code": 200,
            "msg": "SUCCESS",
            "data": {
                "officialRank": {
                    "all": {
                        "ccf": "A",
                        "sciUp": "计算机科学1区",
                        "sciUpTop": "是",
                        "jcr": "Q1",
                        "sciif": "14.8",
                        "emptyField": "-"
                    }
                },
                "customRank": {
                    "rank": ["校内A类"]
                }
            }
        });
        let rank = parse_easyscholar_response("TPAMI", &payload, 1_700_000_000).unwrap();
        assert!(rank.found);
        assert_eq!(rank.official.get("ccf").map(String::as_str), Some("A"));
        assert_eq!(rank.official.get("sciif").map(String::as_str), Some("14.8"));
        assert!(!rank.official.contains_key("emptyField"));
        assert_eq!(rank.custom, vec!["校内A类".to_owned()]);
    }

    #[test]
    fn parses_empty_result_as_not_found() {
        let payload = json!({
            "code": 200,
            "msg": "SUCCESS",
            "data": {
                "officialRank": { "all": {} }
            }
        });
        let rank = parse_easyscholar_response("Unknown Workshop", &payload, 10).unwrap();
        assert!(!rank.found);
        assert!(rank.official.is_empty());
    }

    #[test]
    fn rejects_error_code_payload() {
        let payload = json!({
            "code": 401,
            "msg": "Invalid secretKey"
        });
        let err = parse_easyscholar_response("Nature", &payload, 10).unwrap_err();
        assert_eq!(err.0, 422);
        assert!(err.1.contains("Invalid secretKey"));
    }
}
