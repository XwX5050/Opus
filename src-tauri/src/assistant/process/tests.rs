use super::*;

// Use the test binary as a private launcher and worker on all three OSes.
// The worker deliberately inherits stdout and outlives its launcher.
#[tokio::test]
async fn shutdown_closes_descendants_of_an_exited_launcher() {
    const ROLE: &str = "OPUS_TEST_CHILD_FAMILY_ROLE";
    const READY: &str = "fixture worker ready";
    let fixture = |role: &str| {
        let mut cmd = std::process::Command::new(env::current_exe().unwrap());
        cmd.args([
            "--exact",
            "assistant::process::tests::shutdown_closes_descendants_of_an_exited_launcher",
            "--nocapture",
        ])
        .env(ROLE, role);
        cmd
    };
    match env::var(ROLE).as_deref() {
        Ok("worker") => {
            println!("{READY}");
            std::io::Write::flush(&mut std::io::stdout()).unwrap();
            std::thread::sleep(Duration::from_secs(20));
            return;
        }
        Ok("launcher") => {
            drop(fixture("worker").spawn().unwrap());
            return;
        }
        _ => {}
    }
    let families = Families::default();
    let mut worker = families.spawn(fixture("launcher").into()).unwrap();
    let mut line = String::new();
    timeout(Duration::from_secs(8), async {
        while !line.contains(READY) {
            line.clear();
            assert_ne!(worker.output.read_line(&mut line).await.unwrap(), 0);
        }
    })
    .await
    .expect("worker did not start");
    families.stop_all();
    timeout(
        Duration::from_secs(2),
        worker.output.read_to_end(&mut Vec::new()),
    )
    .await
    .expect("worker survived its job or process group")
    .unwrap();
}

#[cfg(unix)]
mod unix {
    use super::*;
    use crate::assistant::Runs;
    use std::ffi::CString;
    use std::fs::{self, File, OpenOptions};
    use std::io::{ErrorKind, Read};
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    use std::time::Instant;

    fn fixture(script: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let cli = dir.path().join("claude");
        fs::write(&cli, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(cli, fs::Permissions::from_mode(0o700)).unwrap();
        dir
    }

    // Both the launcher and its worker keep this pipe open. EOF proves neither
    // process is still running, even when the OS has yet to reap their zombies.
    fn blocked_family() -> (tempfile::TempDir, File) {
        let dir = fixture(
            r#"
            read -r _ || exit 1
            exec 3>"${0%/*}/pipe"
            /bin/sleep 20 &
            printf X >&3
            wait
            "#,
        );
        let path = dir.path().join("pipe");
        let name = CString::new(path.as_os_str().as_encoded_bytes()).unwrap();
        // SAFETY: name is a valid NUL-terminated path in our private directory.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        let pipe = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(path)
            .unwrap();
        (dir, pipe)
    }

    async fn ready<T: std::fmt::Debug>(
        pipe: &mut File,
        request: impl std::future::Future<Output = T>,
    ) {
        tokio::select! {
            _ = wait_for_worker(pipe) => {},
            result = request => panic!("request ended early: {result:?}"),
        }
    }

    async fn wait_for_worker(pipe: &mut File) {
        timeout(Duration::from_secs(4), async {
            while !matches!(pipe.read(&mut [0]), Ok(1)) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("fixture did not launch its worker");
        assert_eq!(
            pipe.read(&mut [0]).unwrap_err().kind(),
            ErrorKind::WouldBlock
        );
    }

    fn assert_stopped(mut pipe: File) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !matches!(pipe.read(&mut [0]), Ok(0)) {
            assert!(
                Instant::now() < deadline,
                "the CLI or its worker survived shutdown"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    async fn chat(runs: &Runs, paths: &[PathBuf]) -> Result<String, Failure> {
        runs.submit(
            runs.start("run").unwrap(),
            "chat",
            Provider::Claude,
            paths,
            None,
            "hello",
            Choice::default(),
            |_| Ok(()),
        )
        .await
    }

    #[tokio::test]
    async fn shutdown_stops_a_busy_session_without_another_runtime_poll() {
        let (dir, mut pipe) = blocked_family();
        let paths = [dir.path().to_path_buf()];
        let runs = Runs::default();
        let request = chat(&runs, &paths);
        tokio::pin!(request);
        ready(&mut pipe, &mut request).await;
        runs.stop_all();
        assert_stopped(pipe);
    }

    #[tokio::test]
    async fn shutdown_stops_discovery_and_prevents_late_spawns() {
        let (dir, mut pipe) = blocked_family();
        let paths = [dir.path().to_path_buf()];
        let families = Families::default();
        let (_stop, mut cancel) = oneshot::channel();
        let request = families.execute(
            Provider::Claude,
            &paths,
            Task::Models(None),
            &mut cancel,
            |_| Ok(()),
        );
        tokio::pin!(request);
        ready(&mut pipe, &mut request).await;
        families.stop_all();
        families.stop_all();
        assert_stopped(pipe);
        assert!(matches!(
            families.open(
                Provider::Claude,
                &paths,
                None,
                "late",
                &Choice::default(),
                None,
                None
            ),
            Err(Failure::Cancelled)
        ));
    }

    #[tokio::test]
    async fn cancelled_turn_terminates_an_uncooperative_family_after_the_handshake_deadline() {
        let (dir, mut pipe) = blocked_family();
        let paths = [dir.path().to_path_buf()];
        let runs = Runs::default();
        let request = chat(&runs, &paths);
        tokio::pin!(request);
        ready(&mut pipe, &mut request).await;
        runs.cancel("run");
        let result = timeout(Duration::from_secs(4), request).await.unwrap();
        assert_eq!(result, Err(Failure::Cancelled));
        assert_stopped(pipe);
    }

    #[tokio::test]
    async fn closed_detects_eof_even_with_a_buffered_notification() {
        let dir = fixture(
            r#"
            printf '%s\n' '{"type":"system"}'
            exec 1>&-
            exec /bin/sleep 20
            "#,
        );
        let paths = [dir.path().to_path_buf()];
        let families = Families::default();
        let mut client = families
            .open(
                Provider::Claude,
                &paths,
                None,
                "chat",
                &Choice::default(),
                None,
                None,
            )
            .unwrap();
        timeout(Duration::from_secs(2), async {
            while !client.closed().await {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("closed stdout was hidden by a pending notification");
    }

    #[tokio::test]
    async fn discovery_drains_verbose_stderr_and_returns_only_an_error_kind() {
        let dir = fixture(
            r#"
            read -r _ || exit 1
            /bin/dd if=/dev/zero bs=4096 count=64 >&2 2>/dev/null
            printf '%s\n' 'authentication failed' >&2
            "#,
        );
        let paths = [dir.path().to_path_buf()];
        let (_stop, mut cancel) = oneshot::channel();
        let result = timeout(
            Duration::from_secs(4),
            execute(
                Provider::Claude,
                &paths,
                Task::Models(None),
                &mut cancel,
                |_| panic!("stderr reached the UI"),
            ),
        )
        .await
        .unwrap();
        assert_eq!(result, Err(Failure::Auth));
    }
}
