//! Local Rust runtime supervisor with health probing, log capture, and
//! Win32 Job Object process-tree lifetime management.

use crate::config::{AppConfig, RuntimeCandidate};
use serde_json::{Value, json};
use std::{
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    net::{SocketAddr, TcpStream},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone)]
pub struct CheckItem {
    pub label: String,
    pub value: String,
    pub ok: bool,
}

impl CheckItem {
    fn to_json(&self) -> Value {
        json!({
            "label": self.label,
            "value": self.value,
            "ok": self.ok,
        })
    }
}

#[derive(Debug, Clone)]
pub enum RuntimeState {
    Checking {
        headline: String,
        detail: String,
    },
    Starting {
        headline: String,
        detail: String,
        logs: Vec<String>,
    },
    Ready {
        url: String,
        port: u16,
    },
    Error {
        headline: String,
        detail: String,
        checks: Vec<CheckItem>,
        logs: Vec<String>,
        setup_command: String,
    },
}

impl RuntimeState {
    pub fn to_status_payload(&self) -> Option<Value> {
        match self {
            RuntimeState::Checking { headline, detail } => Some(json!({
                "state": "checking",
                "headline": headline,
                "detail": detail,
                "checks": [],
                "logs": [],
                "setupCommand": "",
            })),
            RuntimeState::Starting {
                headline,
                detail,
                logs,
            } => Some(json!({
                "state": "starting",
                "headline": headline,
                "detail": detail,
                "checks": [],
                "logs": logs,
                "setupCommand": "",
            })),
            RuntimeState::Error {
                headline,
                detail,
                checks,
                logs,
                setup_command,
            } => Some(json!({
                "state": "error",
                "headline": headline,
                "detail": detail,
                "checks": checks.iter().map(CheckItem::to_json).collect::<Vec<_>>(),
                "logs": logs,
                "setupCommand": setup_command,
            })),
            RuntimeState::Ready { .. } => None,
        }
    }
}

#[cfg(windows)]
struct JobGuard(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for JobGuard {}

#[cfg(windows)]
impl JobGuard {
    fn create_and_assign(pid: u32) -> Option<Self> {
        use std::mem::size_of;
        use windows::Win32::{
            Foundation::CloseHandle,
            System::{
                JobObjects::{
                    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
                    SetInformationJobObject,
                },
                Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE},
            },
        };
        unsafe {
            let job = CreateJobObjectW(None, None).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .is_err()
            {
                let _ = CloseHandle(job);
                return None;
            }
            if let Ok(proc_handle) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
            {
                let assigned = AssignProcessToJobObject(job, proc_handle).is_ok();
                let _ = CloseHandle(proc_handle);
                if assigned {
                    return Some(Self(job));
                }
            }
            let _ = CloseHandle(job);
            None
        }
    }
}

#[cfg(windows)]
impl Drop for JobGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

struct ManagedProcess {
    child: Child,
    #[cfg(windows)]
    _job: Option<JobGuard>,
}

type StateListener = Box<dyn Fn(RuntimeState) + Send + Sync>;

struct Inner {
    config: AppConfig,
    managed: Mutex<Option<ManagedProcess>>,
    logs: Mutex<Vec<String>>,
    attempt: AtomicU64,
    listener: Mutex<Option<StateListener>>,
}

#[derive(Clone)]
pub struct RuntimeSupervisor {
    inner: Arc<Inner>,
}

impl RuntimeSupervisor {
    pub fn new(config: AppConfig) -> Self {
        Self {
            inner: Arc::new(Inner {
                config,
                managed: Mutex::new(None),
                logs: Mutex::new(Vec::new()),
                attempt: AtomicU64::new(0),
                listener: Mutex::new(None),
            }),
        }
    }

    pub fn set_listener(&self, f: impl Fn(RuntimeState) + Send + Sync + 'static) {
        *self.inner.listener.lock().unwrap() = Some(Box::new(f));
    }

    pub fn start(&self) {
        let attempt = self.inner.attempt.fetch_add(1, Ordering::SeqCst) + 1;
        let sup = self.clone();
        thread::spawn(move || sup.run_startup(attempt));
    }

    pub fn restart(&self) {
        self.stop_if_owned();
        self.start();
    }

    pub fn stop_if_owned(&self) {
        if let Some(mut managed) = self.inner.managed.lock().unwrap().take() {
            let _ = managed.child.kill();
            let _ = managed.child.wait();
            // Dropping `_job` closes the Win32 Job Object and guarantees any child
            // OCR helper processes terminate cleanly too.
        }
    }

    fn emit(&self, attempt: u64, state: RuntimeState) {
        if self.inner.attempt.load(Ordering::SeqCst) != attempt {
            return;
        }
        if let Some(cb) = self.inner.listener.lock().unwrap().as_ref() {
            cb(state);
        }
    }

    fn push_log(&self, line: String) {
        let mut logs = self.inner.logs.lock().unwrap();
        logs.push(line);
        if logs.len() > 80 {
            let drain = logs.len() - 80;
            logs.drain(..drain);
        }
    }

    fn snapshot_logs(&self) -> Vec<String> {
        self.inner.logs.lock().unwrap().clone()
    }

    fn run_startup(&self, attempt: u64) {
        let cfg = &self.inner.config;
        cfg.ensure_data_directories();
        let port = cfg.web_port();
        let web_url = cfg.web_url(port);

        self.emit(
            attempt,
            RuntimeState::Checking {
                headline: "正在检查本机服务".into(),
                detail: format!("尝试连接 {web_url}"),
            },
        );

        // Fast-path: attach directly if an existing healthy Folio Rust service is running.
        if probe_health(port, Duration::from_millis(500)).is_some() {
            self.emit(attempt, RuntimeState::Ready { url: web_url, port });
            return;
        }

        let Some(runtime) = cfg.discover_runtime() else {
            let checks = self.build_checks(None, port);
            self.emit(
                attempt,
                RuntimeState::Error {
                    headline: "尚未检测到可用的本机运行时".into(),
                    detail: "未找到内置或已构建的 Folio Rust 服务与 PDFium，请先完成构建。".into(),
                    checks,
                    logs: self.snapshot_logs(),
                    setup_command: "npm ci && npm run desktop:build".into(),
                },
            );
            return;
        };

        self.emit(
            attempt,
            RuntimeState::Starting {
                headline: "正在启动本地文献服务".into(),
                detail: format!("使用{} · 端口 {port}", runtime.label),
                logs: self.snapshot_logs(),
            },
        );

        if let Err(reason) = self.launch_managed(&runtime) {
            self.push_log(format!("[Folio] spawn failed: {reason}"));
            let checks = self.build_checks(Some(&runtime), port);
            self.emit(
                attempt,
                RuntimeState::Error {
                    headline: "无法启动 Folio 后台服务".into(),
                    detail: format!("请检查运行日志或确认端口 {port} 未被占用。"),
                    checks,
                    logs: self.snapshot_logs(),
                    setup_command: "npm ci && npm run desktop:build".into(),
                },
            );
            return;
        }

        let deadline = Instant::now() + Duration::from_secs(45);
        while Instant::now() < deadline {
            if self.inner.attempt.load(Ordering::SeqCst) != attempt {
                return;
            }
            if probe_health(port, Duration::from_millis(450)).is_some() {
                self.emit(attempt, RuntimeState::Ready { url: web_url, port });
                return;
            }
            let exited = {
                let mut guard = self.inner.managed.lock().unwrap();
                match guard.as_mut() {
                    Some(m) => match m.child.try_wait() {
                        Ok(Some(status)) => Some(format!("进程已退出 ({status})")),
                        _ => None,
                    },
                    None => Some("进程未启动".into()),
                }
            };
            if let Some(exit_info) = exited {
                self.stop_if_owned();
                let checks = self.build_checks(Some(&runtime), port);
                self.emit(
                    attempt,
                    RuntimeState::Error {
                        headline: format!("本机服务未能就绪（{exit_info}）"),
                        detail: "可以查看下方日志，或检查 reader.env 中的端口配置。".into(),
                        checks,
                        logs: self.snapshot_logs(),
                        setup_command: "npm ci && npm run desktop:build".into(),
                    },
                );
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }

        self.stop_if_owned();
        let checks = self.build_checks(Some(&runtime), port);
        self.emit(
            attempt,
            RuntimeState::Error {
                headline: "本机服务启动超时".into(),
                detail: "请检查下方运行日志或端口占用情况。".into(),
                checks,
                logs: self.snapshot_logs(),
                setup_command: "npm ci && npm run desktop:build".into(),
            },
        );
    }

    fn launch_managed(&self, runtime: &RuntimeCandidate) -> Result<(), String> {
        self.stop_if_owned();
        self.inner.logs.lock().unwrap().clear();

        let cfg = &self.inner.config;
        let exe = runtime.root_dir.join("bin").join("folio.exe");
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&runtime.root_dir)
            .env("FOLIO_HOME", &cfg.home_dir)
            .env("FOLIO_RUNTIME_ROOT", &runtime.root_dir)
            .env("READER_DESKTOP", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        #[cfg(windows)]
        let job = JobGuard::create_and_assign(child.id());

        let log_file = open_log_file(&cfg.runtime_log);
        let shared_log = Arc::new(Mutex::new(log_file));
        if let Some(stdout) = child.stdout.take() {
            spawn_log_pump(self.clone(), stdout, shared_log.clone());
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_log_pump(self.clone(), stderr, shared_log);
        }

        *self.inner.managed.lock().unwrap() = Some(ManagedProcess {
            child,
            #[cfg(windows)]
            _job: job,
        });
        Ok(())
    }

    fn build_checks(&self, runtime: Option<&RuntimeCandidate>, port: u16) -> Vec<CheckItem> {
        let cfg = &self.inner.config;
        let env_exists = cfg.env_file.is_file();
        vec![
            CheckItem {
                label: "数据目录".into(),
                value: cfg.home_dir.display().to_string(),
                ok: cfg.home_dir.is_dir(),
            },
            CheckItem {
                label: "配置文件".into(),
                value: if env_exists {
                    format!("reader.env (端口 {port})")
                } else {
                    "未创建 reader.env".into()
                },
                ok: env_exists,
            },
            CheckItem {
                label: "运行时来源".into(),
                value: runtime
                    .map(|r| format!("{} ({})", r.label, r.root_dir.display()))
                    .unwrap_or_else(|| "未检测到 folio.exe、pdfium.dll 或前端资源".into()),
                ok: runtime.is_some(),
            },
        ]
    }
}

fn open_log_file(path: &std::path::Path) -> Option<File> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .ok()?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let _ = writeln!(file, "\n=== Folio Windows Desktop launch ({ts}) ===");
    Some(file)
}

fn spawn_log_pump<R: Read + Send + 'static>(
    sup: RuntimeSupervisor,
    reader: R,
    file: Arc<Mutex<Option<File>>>,
) {
    thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line in buf.lines().map_while(Result::ok) {
            if let Ok(mut guard) = file.lock()
                && let Some(f) = guard.as_mut()
            {
                let _ = writeln!(f, "{line}");
            }
            if !line.trim().is_empty() {
                sup.push_log(line);
            }
        }
    });
}

/// Lightweight loopback HTTP/1.1 probe for `GET /api/health`.
pub fn probe_health(port: u16, timeout: Duration) -> Option<String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, timeout).ok()?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let req =
        format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::with_capacity(512);
    let _ = stream.read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf);
    let (head, body) = text.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") && !head.starts_with("HTTP/1.0 200") {
        return None;
    }
    let parsed: Value = serde_json::from_str(body.trim()).ok()?;
    if parsed["backend"].as_str() == Some("folio-rust") {
        Some(parsed["version"].as_str().unwrap_or("").to_owned())
    } else {
        None
    }
}
