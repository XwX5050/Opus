//! A launcher must join the kill-on-close job before it can create workers.
use super::{Child, Command, Failure};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::{
    Foundation::{INVALID_HANDLE_VALUE, WAIT_TIMEOUT},
    System::{Diagnostics::ToolHelp::*, JobObjects::*, Threading::*},
};

pub(super) fn prepare(command: &mut Command) {
    command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
}

pub(super) fn exited(child: &Child) -> bool {
    let Some(process) = child.raw_handle() else {
        return true;
    };
    // SAFETY: the process handle is borrowed for a nonblocking poll.
    unsafe { WaitForSingleObject(process, 0) != WAIT_TIMEOUT }
}

pub(super) struct Family {
    _job: OwnedHandle,
}
impl Family {
    pub(super) fn own(child: &Child) -> Result<Self, Failure> {
        let process = child.raw_handle().ok_or(Failure::Unavailable)?;
        // SAFETY: the child stays alive throughout configuration. OwnedHandle
        // closes the unnamed job exactly once, terminating remaining workers.
        unsafe {
            let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if raw.is_null() {
                return Err(Failure::Unavailable);
            }
            let job = OwnedHandle::from_raw_handle(raw);
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(
                job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(info).cast(),
                std::mem::size_of_val(&info) as u32,
            ) == 0
                || AssignProcessToJobObject(job.as_raw_handle(), process) == 0
            {
                return Err(Failure::Unavailable);
            }
            resume(child)?;
            Ok(Self { _job: job })
        }
    }
}

// Stable Rust does not expose the suspended primary thread on Child. Look it
// up once and verify the opened handle's owner before resuming it. Failure
// drops the job and the still-suspended child, never an uncontained CLI.
fn resume(child: &Child) -> Result<(), Failure> {
    let pid = child.id().ok_or(Failure::Unavailable)?;
    // SAFETY: every returned handle is checked and owned exactly once.
    // The thread entry is initialized with the size required by Tool Help.
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(Failure::Unavailable);
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut entry = THREADENTRY32 {
            dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        let mut found = Thread32First(snapshot.as_raw_handle(), &mut entry);
        while found != 0 {
            if entry.th32OwnerProcessID == pid {
                let access = THREAD_QUERY_LIMITED_INFORMATION | THREAD_SUSPEND_RESUME;
                let raw = OpenThread(access, 0, entry.th32ThreadID);
                if raw.is_null() {
                    return Err(Failure::Unavailable);
                }
                let thread = OwnedHandle::from_raw_handle(raw);
                if GetProcessIdOfThread(thread.as_raw_handle()) == pid
                    && !exited(child)
                    && ResumeThread(thread.as_raw_handle()) == 1
                {
                    return Ok(());
                }
                break;
            }
            found = Thread32Next(snapshot.as_raw_handle(), &mut entry);
        }
    }
    Err(Failure::Unavailable)
}
