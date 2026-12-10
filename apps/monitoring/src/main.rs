// Panara Cloud's metrics collector: samples the host (and, when asked,
// containers) into ./monitoring.db and serves the readings to the agent.
// README.md is its specification: configuration, HTTP, database, sampling.

mod alerts;
mod buckets;
mod clock;
mod config;
mod containers;
mod cron;
mod engine;
mod gotext;
mod host;
mod json;
mod server;
mod store;

use crate::clock::Moment;
use crate::config::Config;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use std::convert::Infallible;
use std::net::{SocketAddr, ToSocketAddrs};
use std::path::Path;
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};
use tokio::time::{MissedTickBehavior, interval_at};

pub fn log(message: impl std::fmt::Display) {
    let now = Moment::now();
    let stamp = now.rfc3339();
    eprintln!(
        "{} {} {message}",
        stamp[..10].replace('-', "/"),
        &stamp[11..19]
    );
}

fn every(seconds: i64) -> tokio::time::Interval {
    let period = Duration::from_secs(seconds.max(1) as u64);
    let mut ticks = interval_at(tokio::time::Instant::now() + period, period);
    // A round that overruns is followed at once by one more, then the
    // schedule continues.
    ticks.set_missed_tick_behavior(MissedTickBehavior::Skip);
    ticks
}

async fn blocking<T: Send + 'static>(
    db: &server::Db,
    work: impl FnOnce(&rusqlite::Connection) -> T + Send + 'static,
) -> T {
    let db = db.clone();
    tokio::task::spawn_blocking(move || work(&db.lock().unwrap_or_else(|p| p.into_inner())))
        .await
        .expect("a database task does not panic")
}

async fn sample_server(config: Config, db: server::Db) {
    let host = host::Host::from_env();
    let alerts = alerts::Alerts::new(&config);
    log(format!(
        "Refreshing server metrics every {}s",
        config.server.refresh_rate
    ));
    let mut ticks = every(config.server.refresh_rate);
    loop {
        ticks.tick().await;
        let reading = host.sample().await;
        let saved = reading.clone();
        if let Err(e) = blocking(&db, move |db| store::save_server(db, &saved)).await {
            log(format!("Error saving metrics: {e}"));
        }
        if let Err(e) = alerts.check(&reading).await {
            log(format!("Error checking thresholds: {e}"));
        }
    }
}

async fn sample_containers(config: Config, db: server::Db) {
    let rules = containers::Rules {
        include: config.containers.services.include.clone(),
        exclude: config.containers.services.exclude.clone(),
    };
    if rules.include.is_empty() {
        log("No services to monitor. Skipping container metrics collection");
        return;
    }
    let engine = engine::Engine::from_env();
    let mut ticks = every(config.container_refresh());
    loop {
        ticks.tick().await;
        match containers::round(&engine, &rules).await {
            Ok(readings) => {
                for reading in readings {
                    let name = reading.name.clone();
                    if let Err(e) =
                        blocking(&db, move |db| store::save_container(db, &reading)).await
                    {
                        log(format!(
                            "Error saving metrics for {}: {e}",
                            containers::service(&name)
                        ));
                    }
                }
            }
            Err(e) => log(format!("Error getting docker stats: {e}")),
        }
    }
}

async fn clean_up(schedule: cron::Schedule, retention_days: i64, db: server::Db) {
    while let Some(next) = schedule.next(Moment::now()) {
        let wait = u64::try_from(next.0 - Moment::now().0).unwrap_or(0);
        // Sleep on the wall clock in short steps, so a suspended or adjusted
        // clock does not push the run far past its time.
        let deadline = SystemTime::now() + Duration::from_nanos(wait);
        while let Ok(left) = deadline.duration_since(SystemTime::now()) {
            tokio::time::sleep(left.min(Duration::from_secs(60))).await;
        }
        let cutoff = Moment::now()
            .plus(-i128::from(retention_days) * 86_400 * clock::SECOND)
            .rfc3339();
        let db = db.clone();
        tokio::spawn(async move {
            let shown = cutoff.clone();
            match blocking(&db, move |db| store::delete_before(db, &cutoff)).await {
                Ok(()) => {
                    log(format!(
                        "Metrics deleted (older than {retention_days} days)"
                    ));
                    log(format!("Cutoff date for both tables: {shown}"));
                }
                Err(e) => log(format!("Error during metrics cleanup: {e}")),
            }
        });
    }
    log("The cleanup schedule names no time in the next five years; it will not run");
}

fn listen_address(port: u16) -> Result<SocketAddr, String> {
    let host = config::var("MONITORING_LISTEN_HOST").unwrap_or_else(|| "0.0.0.0".into());
    (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|e| format!("{host}: {e}"))?
        .find(SocketAddr::is_ipv4)
        .ok_or_else(|| format!("{host} has no IPv4 address"))
}

async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! {
        _ = term.recv() => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}

async fn serve(config: Config, schedule: cron::Schedule, db: server::Db) -> ExitCode {
    let port = match u16::try_from(config.port()) {
        Ok(port) => port,
        Err(_) => {
            log(format!("Invalid port {}", config.port()));
            return ExitCode::FAILURE;
        }
    };
    let address = match listen_address(port) {
        Ok(address) => address,
        Err(e) => {
            log(format!("Cannot listen: {e}"));
            return ExitCode::FAILURE;
        }
    };
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(e) => {
            log(format!("Cannot listen on {address}: {e}"));
            return ExitCode::FAILURE;
        }
    };
    log(format!(
        "Started metrics cleanup job (retention: {} days, cron: {})",
        config.server.retention_days, config.server.cron_job
    ));
    tokio::spawn(clean_up(schedule, config.server.retention_days, db.clone()));
    tokio::spawn(sample_containers(config.clone(), db.clone()));
    tokio::spawn(sample_server(config.clone(), db.clone()));

    let app = Arc::new(server::App {
        db: db.clone(),
        token: config.server.token.clone(),
    });
    log(format!("Server starting on {address}"));
    let mut shutdown = std::pin::pin!(shutdown_signal());
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let _ = stream.set_nodelay(true);
                let app = app.clone();
                let service = service_fn(move |request: hyper::Request<hyper::body::Incoming>| {
                    let app = app.clone();
                    async move {
                        let (parts, _) = request.into_parts();
                        Ok::<_, Infallible>(app.handle(&parts.method, &parts.uri, &parts.headers).await)
                    }
                });
                let connection = hyper::server::conn::http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(Duration::from_secs(30))
                    .serve_connection(TokioIo::new(stream), service);
                tokio::spawn(async move {
                    let _ = connection.await;
                });
            }
            _ = &mut shutdown => break,
        }
    }
    // Wait for a write in progress: the journal that would roll it back lives
    // in the container, not next to the database.
    blocking(&db, |_| ()).await;
    ExitCode::SUCCESS
}

fn main() -> ExitCode {
    let raw = config::var("METRICS_CONFIG").unwrap_or_default();
    log("Environment variables:");
    log(format!("METRICS_CONFIG: {}", config::redacted(&raw)));
    let config = match Config::parse(&raw) {
        Ok(config) => config,
        Err(e) => {
            log(e);
            return ExitCode::FAILURE;
        }
    };
    let db = match store::open(Path::new("./monitoring.db")) {
        Ok(db) => Arc::new(Mutex::new(db)),
        Err(e) => {
            log(format!("Cannot open ./monitoring.db: {e}"));
            return ExitCode::FAILURE;
        }
    };
    let schedule = match cron::Schedule::parse(&config.server.cron_job) {
        Ok(schedule) => schedule,
        Err(e) => {
            log(format!("Error starting metrics cleanup system: {e}"));
            return ExitCode::FAILURE;
        }
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    runtime.block_on(serve(config, schedule, db))
}
