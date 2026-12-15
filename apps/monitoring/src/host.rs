// Host readings (README.md, Sampling, Server) from the host's procfs and
// sysfs, mounted into the container and named by HOST_PROC and HOST_SYS.

use crate::clock::Moment;
use crate::store::ServerReading;
use std::path::PathBuf;
use std::time::Duration;

pub struct Host {
    proc: PathBuf,
    sys: PathBuf,
    cpus: i64,
}

fn root(variable: &str, default: &str) -> PathBuf {
    PathBuf::from(crate::config::var(variable).unwrap_or_else(|| default.into()))
}

fn read(path: impl AsRef<std::path::Path>) -> Option<String> {
    std::fs::read_to_string(path).ok()
}

/// CPU time counters of the first `stat` line, in seconds, in the order
/// user, nice, system, idle, iowait, irq, softirq, steal, guest, guest_nice.
pub fn cpu_times(stat: &str) -> Option<[f64; 10]> {
    let fields: Vec<&str> = stat.lines().next()?.split_whitespace().collect();
    if fields.len() < 8 || !fields[0].starts_with("cpu") {
        return None;
    }
    let mut times = [0.0; 10];
    for (slot, field) in times.iter_mut().zip(&fields[1..]) {
        *slot = field.parse::<f64>().ok()? / 100.0;
    }
    Some(times)
}

fn total_and_busy(t: &[f64; 10]) -> (f64, f64) {
    let [
        user,
        nice,
        system,
        idle,
        iowait,
        irq,
        softirq,
        steal,
        guest,
        guest_nice,
    ] = *t;
    let total = user + system + idle + nice + iowait + irq + softirq + steal + guest + guest_nice;
    let total = total - guest - guest_nice;
    (total, total - idle - iowait)
}

pub fn busy_percent(before: &[f64; 10], after: &[f64; 10]) -> f64 {
    let (total1, busy1) = total_and_busy(before);
    let (total2, busy2) = total_and_busy(after);
    if busy2 <= busy1 {
        return 0.0;
    }
    if total2 <= total1 {
        return 100.0;
    }
    ((busy2 - busy1) / (total2 - total1) * 100.0).clamp(0.0, 100.0)
}

/// An unsigned integer with Go's base prefixes (`0x`, `0o`, `0b`, a leading
/// `0` for octal), as `/proc/cpuinfo` writes Arm ids.
fn unsigned(text: &str, bits: u32) -> Option<u64> {
    let (digits, radix) = if let Some(hex) = text.strip_prefix("0x").or(text.strip_prefix("0X")) {
        (hex, 16)
    } else if let Some(bin) = text.strip_prefix("0b").or(text.strip_prefix("0B")) {
        (bin, 2)
    } else if let Some(oct) = text.strip_prefix("0o").or(text.strip_prefix("0O")) {
        (oct, 8)
    } else if text.len() > 1 && text.starts_with('0') {
        (&text[1..], 8)
    } else {
        (text, 10)
    };
    if digits.is_empty() || digits.starts_with('+') {
        return None;
    }
    let value = u64::from_str_radix(digits, radix).ok()?;
    (bits >= 64 || value < 1 << bits).then_some(value)
}

fn arm_vendor(id: u64) -> Option<&'static str> {
    Some(match id {
        0x41 => "ARM",
        0x42 => "Broadcom",
        0x43 => "Cavium",
        0x44 => "DEC",
        0x46 => "Fujitsu",
        0x48 => "HiSilicon",
        0x49 => "Infineon",
        0x4d => "Motorola/Freescale",
        0x4e => "NVIDIA",
        0x50 => "APM",
        0x51 => "Qualcomm",
        0x56 => "Marvell",
        0x61 => "Apple",
        0x69 => "Intel",
        0xc0 => "Ampere",
        _ => return None,
    })
}

// Arm's own cores by part number, as arch/arm64/kernel/cpuinfo.c knows them.
fn arm_part(part: u64) -> &'static str {
    match part {
        0x810 => "ARM810",
        0x920 => "ARM920",
        0x922 => "ARM922",
        0x926 => "ARM926",
        0x940 => "ARM940",
        0x946 => "ARM946",
        0x966 => "ARM966",
        0xa20 => "ARM1020",
        0xa22 => "ARM1022",
        0xa26 => "ARM1026",
        0xb02 => "ARM11 MPCore",
        0xb36 => "ARM1136",
        0xb56 => "ARM1156",
        0xb76 => "ARM1176",
        0xc05 => "Cortex-A5",
        0xc07 => "Cortex-A7",
        0xc08 => "Cortex-A8",
        0xc09 => "Cortex-A9",
        0xc0d | 0xc0e => "Cortex-A17",
        0xc0f => "Cortex-A15",
        0xc14 => "Cortex-R4",
        0xc15 => "Cortex-R5",
        0xc17 => "Cortex-R7",
        0xc18 => "Cortex-R8",
        0xc20 => "Cortex-M0",
        0xc21 => "Cortex-M1",
        0xc23 => "Cortex-M3",
        0xc24 => "Cortex-M4",
        0xc27 => "Cortex-M7",
        0xc60 => "Cortex-M0+",
        0xd01 => "Cortex-A32",
        0xd02 => "Cortex-A34",
        0xd03 => "Cortex-A53",
        0xd04 => "Cortex-A35",
        0xd05 => "Cortex-A55",
        0xd06 => "Cortex-A65",
        0xd07 => "Cortex-A57",
        0xd08 => "Cortex-A72",
        0xd09 => "Cortex-A73",
        0xd0a => "Cortex-A75",
        0xd0b => "Cortex-A76",
        0xd0c => "Neoverse-N1",
        0xd0d => "Cortex-A77",
        0xd0e => "Cortex-A76AE",
        0xd13 => "Cortex-R52",
        0xd20 => "Cortex-M23",
        0xd21 => "Cortex-M33",
        0xd40 => "Neoverse-V1",
        0xd41 => "Cortex-A78",
        0xd42 => "Cortex-A78AE",
        0xd43 => "Cortex-A65AE",
        0xd44 => "Cortex-X1",
        0xd46 => "Cortex-A510",
        0xd47 => "Cortex-A710",
        0xd48 => "Cortex-X2",
        0xd49 => "Neoverse-N2",
        0xd4a => "Neoverse-E1",
        0xd4b => "Cortex-A78C",
        0xd4c => "Cortex-X1C",
        0xd4d => "Cortex-A715",
        0xd4e => "Cortex-X3",
        _ => "Undefined",
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Processor {
    pub number: i64,
    pub vendor: String,
    pub model_name: String,
    pub mhz: f64,
}

/// The processors of `/proc/cpuinfo`. A malformed number in a processor,
/// stepping, revision or cache size line ends the list there (that
/// processor and the rest are left out). `max_freq` gives a processor's
/// `cpufreq/cpuinfo_max_freq`, which wins over its `cpu MHz`.
pub fn processors(cpuinfo: &str, max_freq: impl Fn(i64) -> Option<String>) -> Vec<Processor> {
    let finish = |mut p: Processor| {
        if let Some(khz) = max_freq(p.number)
            .and_then(|text| text.lines().next().map(str::to_string))
            .and_then(|line| line.parse::<f64>().ok())
        {
            p.mhz = khz / 1000.0;
            if p.mhz > 9999.0 {
                p.mhz /= 1000.0;
            }
        }
        p
    };
    let mut list = Vec::new();
    let mut processor_name = String::new();
    let mut current: Option<Processor> = None;
    for line in cpuinfo.lines() {
        let mut parts = line.split(':');
        let (Some(key), Some(value)) = (parts.next(), parts.next()) else {
            continue;
        };
        let (key, value) = (key.trim(), value.trim());
        let blank = Processor {
            number: -1,
            ..Processor::default()
        };
        match key {
            "Processor" => processor_name = value.to_string(),
            "processor" | "cpu number" => {
                if let Some(done) = current.take().filter(|c| c.number >= 0) {
                    list.push(finish(done));
                }
                let Ok(number) = value.parse::<i64>() else {
                    return list;
                };
                current = Some(Processor {
                    number: i64::from(number as i32),
                    model_name: processor_name.clone(),
                    ..Processor::default()
                });
            }
            _ => {
                let c = current.get_or_insert(blank);
                match key {
                    "vendorId" | "vendor_id" => {
                        c.vendor = value.to_string();
                        if value.contains("S390") {
                            processor_name = "S390".into();
                        }
                    }
                    "CPU implementer" => {
                        if let Some(vendor) = unsigned(value, 8).and_then(arm_vendor) {
                            c.vendor = vendor.into();
                        }
                    }
                    "model" | "CPU part" => {
                        if c.vendor == "ARM"
                            && let Some(part) = unsigned(value, 16)
                        {
                            c.model_name = arm_part(part).into();
                        }
                    }
                    "Model Name" | "model name" | "cpu" => {
                        c.model_name = value.to_string();
                        if value.contains("POWER") {
                            c.vendor = "IBM".into();
                        }
                    }
                    "stepping" | "revision" | "CPU revision" => {
                        let number = if key == "revision" {
                            value.split('.').next().unwrap_or("")
                        } else {
                            value
                        };
                        if number.parse::<i64>().is_err() {
                            return list;
                        }
                    }
                    "cpu MHz" | "clock" | "cpu MHz dynamic" => {
                        if let Ok(mhz) = value.replacen("MHz", "", 1).parse::<f64>() {
                            c.mhz = mhz;
                        }
                    }
                    "cache size" if value.replacen(" KB", "", 1).parse::<i64>().is_err() => {
                        return list;
                    }
                    _ => {}
                }
            }
        }
    }
    if let Some(done) = current.filter(|c| c.number >= 0) {
        list.push(finish(done));
    }
    list
}

/// Total and available bytes of `meminfo`.
pub fn memory(meminfo: &str) -> (u64, u64) {
    let (mut total, mut free, mut available, mut cached, mut reclaimable) = (0, 0, None, 0, 0);
    for line in meminfo.lines() {
        let mut parts = line.split(':');
        let (Some(key), Some(value), None) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let Ok(kib) = value.trim().replace(" kB", "").parse::<u64>() else {
            continue;
        };
        let bytes = kib.wrapping_mul(1024);
        match key.trim() {
            "MemTotal" => total = bytes,
            "MemFree" => free = bytes,
            "MemAvailable" => available = Some(bytes),
            "Cached" => cached = bytes,
            "SReclaimable" => reclaimable = bytes,
            _ => {}
        }
    }
    (total, available.unwrap_or(cached + reclaimable + free))
}

/// Received and sent bytes over every interface of `net/dev`.
pub fn network(net_dev: &str) -> (u64, u64) {
    let (mut received, mut sent) = (0u64, 0u64);
    for line in net_dev.lines().skip(2) {
        let Some((name, counters)) = line.rsplit_once(':') else {
            continue;
        };
        if name.trim().is_empty() {
            continue;
        }
        let fields: Vec<&str> = counters.split_whitespace().collect();
        let field = |i: usize| fields.get(i).and_then(|f| f.parse::<u64>().ok());
        let (Some(rx), Some(tx)) = (field(0), field(8)) else {
            break;
        };
        received = received.wrapping_add(rx);
        sent = sent.wrapping_add(tx);
    }
    (received, sent)
}

fn unquote(value: &str) -> &str {
    value.trim_matches('"')
}

/// The distribution's name from os-release, else a guess.
pub fn os_name(os_release: Option<&str>, system_release: Option<&str>, uname: &str) -> String {
    if let Some(text) = os_release {
        let (mut id, mut name, mut version) = ("", "", "");
        for line in text.split('\n') {
            if let Some(v) = line.strip_prefix("PRETTY_NAME=") {
                return unquote(v).to_string();
            } else if let Some(v) = line.strip_prefix("NAME=") {
                name = unquote(v);
            } else if let Some(v) = line.strip_prefix("VERSION=") {
                version = unquote(v);
            } else if let Some(v) = line.strip_prefix("ID=") {
                id = unquote(v);
            }
        }
        if !name.is_empty() && !version.is_empty() {
            return format!("{name} {version}");
        }
        if !name.is_empty() {
            return name.to_string();
        }
        if !id.is_empty() {
            return id.to_string();
        }
    }
    if let Some(text) = system_release.map(str::to_lowercase) {
        for (needle, name) in [
            ("red hat", "rhel"),
            ("centos", "centos"),
            ("fedora", "fedora"),
        ] {
            if text.contains(needle) {
                return name.into();
            }
        }
    }
    let uname = uname.to_lowercase();
    for (needle, name) in [
        ("debian", "debian"),
        ("ubuntu", "ubuntu"),
        ("centos", "centos"),
        ("fedora", "fedora"),
        ("red hat", "rhel"),
        ("arch", "arch"),
        ("darwin", "darwin"),
    ] {
        if uname.contains(needle) {
            return name.into();
        }
    }
    std::env::consts::OS.into()
}

/// The number of CPUs in a `Cpus_allowed_list` line (`0-3,6`).
pub fn allowed_cpus(status: &str) -> Option<i64> {
    let list = status
        .lines()
        .find_map(|line| line.strip_prefix("Cpus_allowed_list:"))?
        .trim();
    let mut count = 0;
    for part in list.split(',').filter(|p| !p.is_empty()) {
        count += match part.split_once('-') {
            Some((a, b)) => b.parse::<i64>().ok()? - a.parse::<i64>().ok()? + 1,
            None => {
                part.parse::<i64>().ok()?;
                1
            }
        };
    }
    (count > 0).then_some(count)
}

fn wide<T: TryInto<u64>>(value: T) -> u64 {
    value.try_into().unwrap_or(0)
}

/// Used percent and total GiB of the filesystem holding `/`.
fn disk() -> (f64, f64) {
    let Ok(fs) = rustix::fs::statfs("/") else {
        return (0.0, 0.0);
    };
    let (blocks, free, available, size) = (
        wide(fs.f_blocks),
        wide(fs.f_bfree),
        wide(fs.f_bavail),
        wide(fs.f_bsize),
    );
    let used = blocks.wrapping_sub(free).wrapping_mul(size);
    let unused = available.wrapping_mul(size);
    let percent = match used.wrapping_add(unused) {
        0 => 0.0,
        all => used as f64 / all as f64 * 100.0,
    };
    (
        percent,
        blocks.wrapping_mul(size) as f64 / 1024.0 / 1024.0 / 1024.0,
    )
}

struct Kernel {
    release: String,
    machine: String,
    all: String,
}

fn kernel() -> Kernel {
    let u = rustix::system::uname();
    let text = |c: &std::ffi::CStr| c.to_string_lossy().into_owned();
    Kernel {
        release: text(u.release()),
        machine: text(u.machine()),
        all: [
            u.sysname(),
            u.nodename(),
            u.release(),
            u.version(),
            u.machine(),
        ]
        .map(text)
        .join(" "),
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn uptime() -> i64 {
    rustix::system::sysinfo().uptime
}

#[cfg(not(any(target_os = "linux", target_os = "android")))]
fn uptime() -> i64 {
    0
}

impl Host {
    pub fn from_env() -> Self {
        let cpus = read("/proc/self/status")
            .as_deref()
            .and_then(allowed_cpus)
            .or_else(|| {
                std::thread::available_parallelism()
                    .ok()
                    .map(|n| n.get() as i64)
            })
            .unwrap_or(1);
        Host {
            proc: root("HOST_PROC", "/proc"),
            sys: root("HOST_SYS", "/sys"),
            cpus,
        }
    }

    /// One reading; takes a second, the window CPU use is measured over.
    pub async fn sample(&self) -> ServerReading {
        let (mem_total, mem_available) = read(self.proc.join("meminfo"))
            .as_deref()
            .map(memory)
            .unwrap_or((0, 0));
        let before = read(self.proc.join("stat")).as_deref().and_then(cpu_times);
        tokio::time::sleep(Duration::from_secs(1)).await;
        let after = read(self.proc.join("stat")).as_deref().and_then(cpu_times);
        let cpu = match (before, after) {
            (Some(before), Some(after)) => busy_percent(&before, &after),
            _ => 0.0,
        };
        let cpus = processors(&read(self.proc.join("cpuinfo")).unwrap_or_default(), |n| {
            read(self.sys.join(format!(
                "devices/system/cpu/cpu{n}/cpufreq/cpuinfo_max_freq"
            )))
        });
        let (disk_used, total_disk) = disk();
        let (received, sent) = read(self.proc.join("net/dev"))
            .as_deref()
            .map(network)
            .unwrap_or((0, 0));
        let kernel = kernel();
        let os = os_name(
            read("/etc/os-release").as_deref(),
            read("/etc/system-release").as_deref(),
            &kernel.all,
        );

        let total_gb = mem_total as f64 / 1024.0 / 1024.0 / 1024.0;
        let used_gb = total_gb - mem_available as f64 / 1024.0 / 1024.0 / 1024.0;
        let first = cpus.first();
        ServerReading {
            timestamp: Moment::now().rfc3339(),
            cpu,
            cpu_model: first.map_or_else(String::new, |p| format!("{} {}", p.vendor, p.model_name)),
            cpu_cores: self.cpus,
            cpu_physical_cores: cpus.len() as i64,
            cpu_speed: first.map_or(0.0, |p| p.mhz),
            os: os.clone(),
            distro: os,
            kernel: kernel.release,
            arch: kernel.machine,
            mem_used: used_gb / total_gb * 100.0,
            mem_used_gb: used_gb,
            mem_total: total_gb,
            uptime: uptime(),
            disk_used,
            total_disk,
            network_in: received as f64 / 1024.0 / 1024.0,
            network_out: sent as f64 / 1024.0 / 1024.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu_use_from_two_stat_lines() {
        let before = cpu_times("cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 1 2 3 4 5 6 7 8\n").unwrap();
        let after = cpu_times("cpu  160 0 70 900 60 0 0 0 10 0\n").unwrap();
        // busy +80, total +190 (guest is already in user).
        assert!((busy_percent(&before, &after) - 80.0 / 190.0 * 100.0).abs() < 1e-9);
        assert_eq!(busy_percent(&after, &before), 0.0);
        assert_eq!(cpu_times("intr 1 2 3 4 5 6 7 8"), None);
        assert_eq!(cpu_times("cpu 1 2 3"), None);
        assert!(cpu_times("cpu 1 2 3 4 5 6 7").is_some());
    }

    const X86: &str = "processor\t: 0\nvendor_id\t: GenuineIntel\ncpu family\t: 6\nmodel\t\t: 85\n\
        model name\t: Intel(R) Xeon(R) Gold 6148 CPU @ 2.40GHz\nstepping\t: 4\ncpu MHz\t\t: 2394.374\n\
        cache size\t: 28160 KB\n\nprocessor\t: 1\nvendor_id\t: GenuineIntel\n\
        model name\t: Intel(R) Xeon(R) Gold 6148 CPU @ 2.40GHz\ncpu MHz\t\t: 2394.374\n";

    #[test]
    fn x86_processors() {
        let list = processors(X86, |_| None);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].vendor, "GenuineIntel");
        assert_eq!(
            list[0].model_name,
            "Intel(R) Xeon(R) Gold 6148 CPU @ 2.40GHz"
        );
        assert_eq!(list[0].mhz, 2394.374);
        let capped = processors(X86, |n| (n == 0).then(|| "3700000\n".to_string()));
        assert_eq!((capped[0].mhz, capped[1].mhz), (3700.0, 2394.374));
        let hertz = processors(X86, |_| Some("3700000000".into()));
        assert_eq!(hertz[0].mhz, 3700.0);
    }

    #[test]
    fn arm_processors() {
        let info = "processor\t: 0\nBogoMIPS\t: 50.00\nFeatures\t: fp asimd\nCPU implementer\t: 0x41\n\
            CPU architecture: 8\nCPU variant\t: 0x3\nCPU part\t: 0xd0c\nCPU revision\t: 1\n\n\
            processor\t: 1\nCPU implementer\t: 0x41\nCPU part\t: 0xfff\nCPU revision\t: 1\n";
        let list = processors(info, |_| None);
        assert_eq!(list.len(), 2);
        assert_eq!(
            (list[0].vendor.as_str(), list[0].model_name.as_str()),
            ("ARM", "Neoverse-N1")
        );
        assert_eq!(list[1].model_name, "Undefined");
        let ampere = processors(
            "processor : 0\nCPU implementer : 0xc0\nCPU part : 0xac3\n",
            |_| None,
        );
        assert_eq!(
            (ampere[0].vendor.as_str(), ampere[0].model_name.as_str()),
            ("Ampere", "")
        );
    }

    #[test]
    fn a_bad_number_ends_the_list() {
        let info =
            "processor : 0\nmodel name : A\n\nprocessor : 1\nstepping : x\n\nprocessor : 2\n";
        assert_eq!(processors(info, |_| None).len(), 1);
        assert_eq!(processors("processor : zero\n", |_| None).len(), 0);
        assert!(processors("", |_| None).is_empty());
    }

    #[test]
    fn go_unsigned() {
        assert_eq!(unsigned("0x41", 8), Some(0x41));
        assert_eq!(unsigned("0xd0c", 16), Some(0xd0c));
        assert_eq!(unsigned("0x141", 8), None);
        assert_eq!(unsigned("017", 8), Some(15));
        assert_eq!(unsigned("65", 8), Some(65));
        assert_eq!(unsigned("0", 8), Some(0));
    }

    #[test]
    fn memory_totals() {
        let modern = "MemTotal:       16303428 kB\nMemFree:          891612 kB\n\
            MemAvailable:   10301472 kB\nCached:          8000000 kB\nSReclaimable:     500000 kB\n";
        assert_eq!(memory(modern), (16_303_428 * 1024, 10_301_472 * 1024));
        let old = "MemTotal: 1000 kB\nMemFree: 100 kB\nCached: 200 kB\nSReclaimable: 50 kB\n";
        assert_eq!(memory(old), (1000 * 1024, 350 * 1024));
    }

    #[test]
    fn network_totals() {
        let dev = "Inter-|   Receive                                                |  Transmit\n \
            face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n    \
            lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0\n  \
            eth0: 2048 20 0 0 0 0 0 0 512 5 0 0 0 0 0 0\n";
        assert_eq!(network(dev), (3048, 1512));
    }

    #[test]
    fn operating_system() {
        let ubuntu = "NAME=\"Ubuntu\"\nVERSION=\"24.04.1 LTS (Noble Numbat)\"\nID=ubuntu\n\
            PRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\nVERSION_ID=\"24.04\"\n";
        assert_eq!(os_name(Some(ubuntu), None, ""), "Ubuntu 24.04.1 LTS");
        assert_eq!(
            os_name(Some("NAME=Debian\nVERSION=\"12\"\n"), None, ""),
            "Debian 12"
        );
        assert_eq!(os_name(Some("NAME=Alpine\n"), None, ""), "Alpine");
        assert_eq!(os_name(Some("ID=nixos\n"), None, ""), "nixos");
        assert_eq!(
            os_name(Some(""), Some("CentOS Stream release 9"), ""),
            "centos"
        );
        assert_eq!(
            os_name(None, None, "Linux h 6.8.0 #45-Ubuntu SMP x86_64"),
            "ubuntu"
        );
        assert_eq!(os_name(None, None, "Linux h 6.8.0 #1 SMP aarch64"), "arch");
    }

    #[test]
    fn cpus_this_process_may_use() {
        assert_eq!(allowed_cpus("Name:\tx\nCpus_allowed_list:\t0-3\n"), Some(4));
        assert_eq!(allowed_cpus("Cpus_allowed_list:\t0-3,6,8-9\n"), Some(7));
        assert_eq!(allowed_cpus("Cpus_allowed:\tf\n"), None);
    }
}
