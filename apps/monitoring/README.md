# Panara Cloud monitoring

The metrics collector behind Panara Cloud's server and service monitoring. The
agent runs it as the `panara-cloud-monitoring` Swarm service (image
`<registry>/<owner>/panara-cloud-monitoring`, built from `Dockerfile` here) on
the panel host and on every monitored server.

It is a small Rust program: one static binary in an otherwise empty image. It
samples the host and, optionally, containers, keeps the readings in SQLite and
answers the agent over HTTP. The agent and the backend are its only clients;
this file is the contract between them.

## Development

```bash
cargo test                 # unit tests, including SQLite (bundled)
cargo clippy --all-targets -- -D warnings
cargo run                  # needs METRICS_CONFIG, see below; Linux for real host data
```

On a Mac the program builds and serves, but host sampling reads Linux files
and reports zeros. The image is built on Linux:

```bash
docker build -f apps/monitoring/Dockerfile -t panara-cloud-monitoring .
```

## Specification

### Configuration

All settings come from the environment. A `.env` file in the working directory
is read first (for local runs); variables already set win over it. Lines are
`KEY=value`, optionally prefixed by `export `; values may be single-quoted
(literal, may span lines), double-quoted (`\n`, `\"`, `\\` escapes, may span
lines) or bare (a ` #` starts a comment). `#` lines are comments.

`METRICS_CONFIG` (required) is JSON:

```json
{
  "server": {
    "type": "Remote",
    "refreshRate": 60,
    "port": 4500,
    "token": "<bearer token>",
    "urlCallback": "https://panel.example.test/live/monitoring/alert",
    "retentionDays": 2,
    "cronJob": "0 0 * * *",
    "thresholds": { "cpu": 0, "memory": 0 }
  },
  "containers": {
    "refreshRate": 60,
    "services": { "include": ["app-a1b2c3"], "exclude": [] }
  }
}
```

- Every key is optional in the JSON; a missing one is `0`, `""` or `[]`.
  Unknown keys are ignored. A value of the wrong type (a string port, a
  fractional refresh rate) makes the JSON invalid.
- The program exits with status 1, before listening, when `METRICS_CONFIG` is
  unset or empty or invalid, when `server.token` or `server.urlCallback` is
  empty, when `server.cronJob` is not a valid schedule (below) or when
  `server.refreshRate` is not positive.
- `server.port`: `0` means 3001. `server.type` is only echoed in alerts.
- `containers.refreshRate`: `0` means 60.

Other variables:

| Variable | Default | Use |
| --- | --- | --- |
| `MONITORING_LISTEN_HOST` | empty: all IPv4 interfaces | Address to listen on; the agent sets `127.0.0.1` on servers, where the collector is on the host network |
| `HOST_PROC` | `/proc` | Where the host's procfs is (the image sets `/host/proc`) |
| `HOST_SYS` | `/sys` | Where the host's sysfs is (the image sets `/host/sys`) |
| `DOCKER_HOST` | `unix:///var/run/docker.sock` | Docker Engine socket; only `unix://` paths are understood |

At start the program logs its configuration with the token replaced by `***`.

### HTTP

HTTP/1.1 on `MONITORING_LISTEN_HOST:port`. Paths match case-insensitively and
with or without one trailing slash. Every JSON answer has
`Content-Type: application/json`.

**CORS**, before anything else: a request without `Origin` passes through
unchanged. A non-`OPTIONS` request with `Origin` gets
`Access-Control-Allow-Origin: *` (and `Access-Control-Allow-Headers` echoing a
sent `Access-Control-Request-Headers`). An `OPTIONS` request with `Origin` and
`Access-Control-Request-Method` is a preflight: `204` with
`Access-Control-Allow-Origin: *`,
`Access-Control-Allow-Methods: GET,POST,HEAD,PUT,DELETE,PATCH`,
`Access-Control-Allow-Headers: Origin,Content-Type,Accept,Authorization`
and `Vary: Access-Control-Request-Method, Access-Control-Request-Headers, Origin`,
without authentication. An `OPTIONS` request with `Origin` but no request
method gets `Vary: Origin` and passes through.

**`GET /health`** (and `HEAD`): `200 {"status":"ok"}`, no authentication.

**Authentication**, for every other request whose path is not exactly
`/health`: the `Authorization` header must be `Bearer <server.token>`
(case-sensitive prefix, one space, exact token). Otherwise `401` with one of
`{"error":"Authorization header is required"}` (missing or empty),
`{"error":"Invalid authorization format. Use 'Bearer TOKEN'"}` or
`{"error":"Invalid token"}`.

After authentication an unknown path is `404` `Cannot <METHOD> <path>`
(text/plain); a known path with a method other than `GET`/`HEAD` is `405`
`Method Not Allowed`. `HEAD` answers like `GET` without a body.

Query strings are decoded as forms (`+` is a space, `%XX` escapes); when a key
repeats, the first value counts. A parameter given empty counts as absent.

**`GET /metrics`** has two forms.

*Readings* (no `from`, `to` or `step`): `limit` is `all` or an integer
(default 50; anything unparsable is 50; `0` gives no rows; a negative number
gives every row). The answer is a JSON array of the newest `limit` readings,
oldest first, or `null` when there are none:

```json
[{
  "cpu": "12.34", "cpuModel": "GenuineIntel Intel(R) Xeon(R) …", "cpuCores": 8,
  "cpuPhysicalCores": 8, "cpuSpeed": 2400, "os": "Ubuntu 24.04.1 LTS",
  "distro": "Ubuntu 24.04.1 LTS", "kernel": "6.8.0-45-generic", "arch": "x86_64",
  "memUsed": "41.20", "memUsedGB": "6.43", "memTotal": "15.61", "uptime": 86400,
  "diskUsed": "37.00", "totalDisk": "152.06", "networkIn": "1234.56",
  "networkOut": "321.00", "timestamp": "2026-11-01T01:59:00.123456789Z"
}]
```

`cpu`, `memUsed`, `memUsedGB`, `memTotal`, `diskUsed`, `totalDisk`,
`networkIn` and `networkOut` are strings with two decimals (Go's `%.2f`, so
`NaN` and `+Inf` are possible spellings). A database error is
`500 {"error":"Failed to fetch metrics"}`.

*Buckets* (any of `from`, `to`, `step` present): `from` and `to` are Unix
seconds (a decimal fraction, an exponent and a sign are allowed) or RFC 3339
timestamps (`Z` or a numeric offset, up to nine fraction digits are used);
numbers that are not finite or whose magnitude exceeds 1e11 are refused.
`step` is a whole number of seconds from 1 to 31,622,400. `limit` is ignored,
so a client unsure of the collector's age sends both and tells the answers
apart by shape (object or array). Errors are `400 {"error": …}`:

| Condition | Message |
| --- | --- |
| `from` missing or unparsable | `from must be Unix seconds or an RFC 3339 time` |
| `to` missing or unparsable | `to must be Unix seconds or an RFC 3339 time` |
| `step` missing, not an integer or out of range | `step must be a whole number of seconds` |
| `from` not before `to` | `from must be before to` |
| more than 2000 buckets (`ceil((to - from) / step)`) | `the range holds too many buckets of this step` |

A database error is `500 {"error":"Failed to fetch metrics"}`. The answer:

```json
{
  "from": 1793491200, "to": 1793498400, "step": 1800,
  "buckets": [{
    "start": 1793493000, "first": 1793493000, "last": 1793494740, "count": 30,
    "cpu": {"avg": 44.5, "min": 30, "max": 59}, "cpuMaxAt": 1793494740,
    "memUsed": {"avg": 50, "min": 50, "max": 50},
    "diskUsed": {"avg": 30, "min": 30, "max": 30},
    "networkIn": {"avg": 1, "min": 1, "max": 1},
    "networkOut": {"avg": 0.1, "min": 0.1, "max": 0.1}
  }],
  "latest": {
    "timestamp": "2026-11-01T01:59:00Z", "cpu": 119, "cpuCores": 2,
    "memUsed": 50, "memUsedGB": 4, "memTotal": 8, "diskUsed": 30, "totalDisk": 80,
    "networkIn": 1, "networkOut": 0.1
  }
}
```

The summary is computed as follows; it is what the tests pin down.

1. Times are instants with nanosecond precision; as numbers they are
   `unix_nanoseconds / 1e9` in 64-bit floating point. `from`, `to` and
   `step` are echoed that way.
2. The *previous reading* is the newest row whose `timestamp` sorts (as
   text) before `P(from)`, where `P(t)` is `t` in UTC formatted
   `YYYY-MM-DDTHH:MM:SS` (the second, without fraction or zone).
3. Rows with `P(from) <= timestamp < P(to + 1 s)` are read in text order of
   `timestamp`. A row whose timestamp does not parse as RFC 3339 is skipped;
   the first row at or after `to` ends the scan.
4. For each row at time `t`: if there is a previous reading at time `p`
   with `t - p > 0`, its network rates are
   `max(0, (value - previous value) / seconds(t - p))` for `network_in` and
   `network_out` (megabytes per second); `seconds(d)` is whole seconds plus
   the remaining nanoseconds / 1e9. The row then becomes the previous reading
   (even when `t` is before `from`, and even without a rate). Rows before
   `from` contribute nothing else.
5. The row's bucket index is `floor((t - from) / step)` in nanoseconds. A
   bucket is opened when the index differs from the open bucket's (closing
   that one), with `start = from + index * step` and `first = t`. Each row
   sets `last = t`, adds 1 to `count`, and adds its `cpu`, `mem_used` and
   `disk_used` (and its rates, when it has them) to the bucket's running
   sum, minimum and maximum. `cpuMaxAt` is the time of the first row with
   the bucket's highest CPU.
6. A closed bucket reports `avg = sum / count`, `min` and `max`, rounded
   half away from zero to 2 decimals for CPU, memory and disk and to 5 for
   the rates. A rate with no values is `null`. A bucket exists only when it
   has rows; an empty range is `"buckets": []`.
7. `latest` is the newest row by text order (`null` for an empty table, and
   also when its timestamp does not parse). Its percentages and sizes are
   rounded to 2 decimals; its rates come from the row before it, computed as
   in 4 and rounded to 5 decimals, and are `null` when there is no such row,
   its timestamp does not parse or it is not earlier.

The result depends only on the instants, never on a time zone.

**`GET /metrics/containers`**: `appName` (leading `/` dropped) and `limit`
(as above). Without `appName` the answer is `[]`. Otherwise it is the newest
`limit` rows whose `container_name` equals `appName` or is `LIKE
'<appName>.%'` (SQLite `LIKE`: ASCII case-insensitive, `%` and `_` in
`appName` are wildcards), newest by the `timestamp` column, then ordered by
the stored JSON's `timestamp`, oldest first; `null` when there are none. Each
element is the stored JSON (below) re-encoded with the same field order. A
database error is `500 {"error":"Error getting container metrics: <detail>"}`.

JSON numbers are written like Go's `encoding/json`: the shortest form that
reads back as the same double, without exponent from 1e-6 up to 1e21 and
`1e-7`/`1e+21` style outside it; `<`, `>`, `&`, U+2028 and U+2029 in strings
are written as `\u003c`-style escapes.

### Database

SQLite at `./monitoring.db` (the image's working directory is `/app`; the
agent bind-mounts the host file there), rollback journal (never WAL: only the
database file itself is on the host), 5 s busy timeout. Created when missing:

```sql
CREATE TABLE IF NOT EXISTS server_metrics (
  timestamp TEXT PRIMARY KEY, cpu REAL, cpu_model TEXT, cpu_cores INTEGER,
  cpu_physical_cores INTEGER, cpu_speed REAL, os TEXT, distro TEXT, kernel TEXT,
  arch TEXT, mem_used REAL, mem_used_gb REAL, mem_total REAL, uptime INTEGER,
  disk_used REAL, total_disk REAL, network_in REAL, network_out REAL);
CREATE TABLE IF NOT EXISTS container_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL,
  container_id TEXT NOT NULL, container_name TEXT NOT NULL,
  metrics_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_container_metrics_timestamp ON container_metrics(timestamp);
CREATE INDEX IF NOT EXISTS idx_container_metrics_name ON container_metrics(container_name);
```

Timestamps are the sampling instant in UTC as RFC 3339 with up to nine
fraction digits and trailing zeros (and a bare `.`) dropped:
`2026-11-01T00:00:00.5Z`, `2026-11-01T00:00:00Z`. Every column of a server row
is written (empty strings, not `NULL`). `metrics_json` is the container
reading as JSON:

```json
{"timestamp":"2026-11-01T00:00:00.123Z","CPU":0.35,
 "Memory":{"percentage":0.03,"used":2.262,"total":7.654,"usedUnit":"MB","totalUnit":"GB"},
 "Network":{"input":306,"output":0,"inputUnit":"B","outputUnit":"B"},
 "BlockIO":{"read":28.7,"write":0,"readUnit":"kB","writeUnit":"B"},
 "Container":"7428f5a49039","ID":"7428f5a49039","Name":"app-a1b2c3.1.xyz"}
```

When read back, missing or `null` fields become `0`/`""` and unknown fields
are dropped.

**Retention**: `server.cronJob` is a five-field cron schedule (minute, hour,
day of month, month, day of week; `*`, `?`, lists, ranges, `/step`, `N/step`
meaning `N-max/step`, month and weekday names; day of week 0-6 with 0 =
Sunday) or one of `@yearly`, `@annually`, `@monthly`, `@weekly`, `@daily`,
`@midnight`, `@hourly`, evaluated in UTC. When neither day field starts with
`*`/`?` a day matches either of them, otherwise both. At each run, rows of
both tables with `timestamp` before `now - retentionDays days` (formatted as
above) are deleted, container rows first. A schedule with no time in the next
five years never runs.

### Sampling

**Server**, every `server.refreshRate` seconds, the first one interval after
start (a sample that overruns skips the ticks it missed). Paths below are
under `HOST_PROC`/`HOST_SYS` unless absolute.

| Column | Source |
| --- | --- |
| `cpu` | The first line of `stat` read twice, one second apart. With `total` = user + system + idle + nice + iowait + irq + softirq + steal + guest + guest_nice (each ÷ 100, summed in that order) minus guest minus guest_nice, and `busy` = total − idle − iowait: 0 if busy did not grow, 100 if total did not grow, else `Δbusy / Δtotal × 100` clamped to 0..100 |
| `cpu_model` | `<vendor> <model name>` of the first processor in `cpuinfo` (on Arm: vendor from `CPU implementer`, model from the `CPU part` table) |
| `cpu_cores` | CPUs this process may run on (`Cpus_allowed_list` of `/proc/self/status`) |
| `cpu_physical_cores` | Number of processors in `cpuinfo` (logical, despite the name) |
| `cpu_speed` | First processor's `cpufreq/cpuinfo_max_freq` (kHz ÷ 1000, ÷ 1000 again if above 9999), else its `cpu MHz`, else 0 |
| `os`, `distro` | `/etc/os-release` (bind-mounted from the host): `PRETTY_NAME`, else `NAME VERSION`, else `NAME`, else `ID` (quotes trimmed); else a guess from `/etc/system-release` or `uname`; else `linux` |
| `kernel`, `arch` | `uname` release and machine |
| `mem_total`, `mem_used_gb`, `mem_used` | From `meminfo`: total = `MemTotal` × 1024 ÷ 2³⁰; used GB = total − (`MemAvailable`, or `Cached` + `SReclaimable` + `MemFree` without it) × 1024 ÷ 2³⁰; percent = used GB ÷ total × 100 |
| `uptime` | `sysinfo(2)` uptime, seconds |
| `disk_used`, `total_disk` | `statfs("/")` of the collector's own root: `(blocks − bfree) ÷ (blocks − bfree + bavail) × 100`, and `blocks × bsize ÷ 2³⁰` |
| `network_in`, `network_out` | Received and sent bytes of every interface in `net/dev` summed, ÷ 2²⁰ (megabytes since boot; through `HOST_PROC` this is the collector's own network namespace) |

The timestamp is taken after the CPU second. After saving, alerts are checked.

**Alerts**: when either threshold is above 0: if `thresholds.cpu > 0` and
`cpu > thresholds.cpu`, then if `thresholds.memory > 0` and
`mem_used > thresholds.memory`, the collector POSTs to `urlCallback`
(`Content-Type: application/json`):

```json
{"json":{"ServerType":"Remote","Type":"CPU","Value":93.1,"Threshold":90,
 "Message":"CPU usage (93.10%) exceeded threshold (90.00%)",
 "Timestamp":"2026-11-01T00:00:00.5Z","Token":"<server.token>"}}
```

(`"Type":"Memory"` and `Memory usage (…)` for memory.) Any status but 200 or
a failure is logged; a failed CPU alert skips the memory check of that
sample. Redirects are followed (at most 10; 301/302/303 turn the request
into a `GET` without body, 307/308 repeat the `POST`). `https` uses the
Mozilla root certificates built into the binary. The request has a 30 s
connection timeout and none after that; sampling waits for it.

**Containers**: only when `services.include` is not empty; every
`containers.refreshRate` seconds, the first one interval after start. One
round:

1. List the running containers (`GET /containers/json`) in the Engine's
   order, then ask each for one stats sample at once
   (`GET /containers/<short id>/stats?stream=false`, which takes about a
   second). Only containers whose name (any of the listed names) can match
   the rules below are asked. A container whose sample fails, does not
   arrive within 20 s or has no name is left out.
2. Each sample becomes the text `docker stats` shows: CPU % is
   `(Δtotal_usage ÷ Δsystem_cpu_usage) × online_cpus × 100` (number of
   per-CPU values when `online_cpus` is 0; 0 unless both deltas are
   positive), as `%.2f%%`; memory used is `usage` minus
   `total_inactive_file` (cgroup v1, when below usage) or `inactive_file`
   (when below usage), memory % is used ÷ `limit` × 100 (0 without a limit),
   `%.2f%%`; memory as `<used> / <limit>` in binary units (`%.4g` of the
   value in B, KiB, MiB, GiB, … stepping at 1024); network as
   `<rx> / <tx>` summed over interfaces and block I/O as `<read> / <write>`
   summed over `io_service_bytes_recursive` entries whose op starts with
   r/R or w/W, both in decimal units (`%.3g` in B, kB, MB, GB, … stepping at
   1000). `%g` is Go's: up to that many significant digits, no trailing
   zeros, exponent form (`1e+03`) when the exponent reaches the precision.
   The name is the Engine's name without its leading `/`; the ID is the first
   12 characters.
3. A container is kept when no `exclude` entry is a substring of its name
   and some `include` entry is. Its *service* is its name without a leading
   `/`, cut at the last `-` (a name without `-` is its own service). Only the
   first container of each service in the round is recorded.
4. The text is read back into numbers as the stored JSON above: CPU and
   memory percent are the number before `%`; each size is split at ` / `,
   its number is the text with trailing characters from `M i B G` (memory)
   or `k M G T B` (network, block I/O) removed, its unit the text with
   leading digits and dots removed; memory units `MiB`/`GiB` are written
   `MB`/`GB`. A number that does not parse is 0 (so `512KiB` of memory is
   `0` with unit `KiB`, and `1e+03kB` is 1000 with unit `e+03kB`). These
   quirks are the wire format old readings already have.

### Compatibility notes

- The image runs as root: the Docker socket's group differs per host.
- Container stats come from the Engine API directly; the image carries no
  Docker CLI, shell or C library.
- Readings written by earlier collector images are read as they are, and
  those images can read what this one writes.
