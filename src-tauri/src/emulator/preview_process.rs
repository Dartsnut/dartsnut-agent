use std::io;
#[cfg(any(unix, test))]
use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::time::timeout;

/// The lifetime guard must outlive the launcher, including when `uv` spawns Python.
pub(super) struct PreviewProcess {
    pub(super) child: Child,
    #[cfg(unix)]
    guard: Child,
    #[cfg(windows)]
    job: std::os::windows::io::OwnedHandle,
}

impl PreviewProcess {
    #[cfg(unix)]
    pub(super) fn spawn(command: &mut Command) -> io::Result<Self> {
        // macOS has no parent-death signal. Only the app owns the pipe writer;
        // even SIGKILL closes it. Signal group 0 from inside the private group
        // so a delayed cleanup can never target a recycled launcher's PID.
        let guard = Command::new("/bin/sh")
            .args(["-c", "trap '' TERM; read -r eof; kill -KILL 0"])
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()?;
        let group = guard.id().unwrap() as i32;
        let child = command.process_group(group).spawn()?;
        Ok(Self { child, guard })
    }

    #[cfg(windows)]
    pub(super) fn spawn(command: &mut Command) -> io::Result<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
            SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };

        // A non-inheritable job handle dies with the app even if Rust never unwinds.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if unsafe {
            SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let child = command.kill_on_drop(true).spawn()?;
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.raw_handle().unwrap()) }
            == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { child, job })
    }

    pub(super) async fn stop(mut self) {
        #[cfg(unix)]
        {
            // Preserve the grace period for normal Stop and Reload. The guard
            // ignores TERM and kills any remaining group members on pipe EOF.
            if let Some(group) = self.guard.id() {
                unsafe { libc::kill(-(group as i32), libc::SIGTERM) };
            }
            let _ = timeout(Duration::from_secs(2), self.child.wait()).await;
            drop(self.guard.stdin.take());
            let _ = timeout(Duration::from_secs(1), self.guard.wait()).await;
        }
        #[cfg(windows)]
        drop(self.job);
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = timeout(Duration::from_secs(1), self.child.kill()).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncBufReadExt, BufReader};

    // Run this same test executable in a separate process: dropping the Rust
    // handle in the test runner would not exercise an actual application crash.
    #[tokio::test]
    async fn preview_tree_exits_on_stop_and_owner_death() {
        const ROLE: &str = "DARTSNUT_TEST_PREVIEW_ROLE";
        let worker = |role: &str| {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args(["preview_tree_exits_on_stop_and_owner_death", "--nocapture"])
                .env(ROLE, role)
                .stdin(Stdio::null())
                .stdout(Stdio::inherit());
            command
        };
        match std::env::var(ROLE).as_deref() {
            Ok("owner") => {
                let preview = PreviewProcess::spawn(&mut worker("launcher")).unwrap();
                let mut input = String::new();
                std::io::stdin().read_line(&mut input).unwrap();
                preview.stop().await;
                return;
            }
            Ok("launcher") => {
                worker("engine").spawn().unwrap().wait().await.unwrap();
                return;
            }
            Ok("engine") => {
                println!("preview-ready");
                tokio::time::sleep(Duration::from_secs(20)).await;
                return;
            }
            _ => {}
        }
        for crash in [true, false] {
            let mut owner = worker("owner")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let mut lines = BufReader::new(owner.stdout.take().unwrap()).lines();
            timeout(Duration::from_secs(5), async {
                while !lines
                    .next_line()
                    .await
                    .unwrap()
                    .expect("preview exited early")
                    .contains("preview-ready")
                {}
            })
            .await
            .expect("preview did not start");
            if crash {
                owner.kill().await.unwrap();
            } else {
                drop(owner.stdin.take());
                assert!(timeout(Duration::from_secs(5), owner.wait())
                    .await
                    .unwrap()
                    .unwrap()
                    .success());
            }
            // Both the launcher and its engine inherit stdout. EOF requires both to exit.
            timeout(Duration::from_secs(3), async {
                while lines.next_line().await.unwrap().is_some() {}
            })
            .await
            .expect("an emulator process outlived its owner");
        }
    }
}
