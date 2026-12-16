"""Report or raise the DSH desktop window for the voice wake flow.

Windows-only: uses Win32 ctypes to tell "covered by another app" from
"minimized / hidden in the tray" (Chromium reports both as hidden in
document.visibilityState). States:
  foreground - visible and the active window
  visible    - on screen, but another window is in front
  hidden     - minimized, hidden in the tray, or otherwise not visible

Raise brings a covered window to the foreground with Win32 focus fallbacks.
When the window is hidden/minimized, Win32 ShowWindow(SW_SHOW) is not used:
on Electron it can mark the window visible without repainting it (white
window). Instead the helper writes the optional --show-request FILE so the
desktop shell calls its own show(), waits for the window to appear, then asks
for one more show()/focus() and only activates the already visible window.

Usage: python window-control.py state|raise [--exe NAME] [--show-request FILE]
"""
import ctypes
import json
import os
import sys
import time

if os.name == 'nt':
    from ctypes import wintypes

    u32 = ctypes.WinDLL('user32', use_last_error=True)
    k32 = ctypes.WinDLL('kernel32', use_last_error=True)

    EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    u32.EnumWindows.argtypes = [EnumWindowsProc, wintypes.LPARAM]
    u32.EnumWindows.restype = wintypes.BOOL
    u32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.GetClassNameW.restype = ctypes.c_int
    u32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    u32.GetWindowTextLengthW.restype = ctypes.c_int
    u32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.GetWindowTextW.restype = ctypes.c_int
    u32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    u32.GetWindowThreadProcessId.restype = wintypes.DWORD
    u32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u32.GetWindowRect.restype = wintypes.BOOL
    u32.IsWindowVisible.argtypes = [wintypes.HWND]
    u32.IsWindowVisible.restype = wintypes.BOOL
    u32.IsIconic.argtypes = [wintypes.HWND]
    u32.IsIconic.restype = wintypes.BOOL
    u32.GetForegroundWindow.restype = wintypes.HWND
    u32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    u32.ShowWindow.restype = wintypes.BOOL
    u32.SetForegroundWindow.argtypes = [wintypes.HWND]
    u32.SetForegroundWindow.restype = wintypes.BOOL
    u32.BringWindowToTop.argtypes = [wintypes.HWND]
    u32.BringWindowToTop.restype = wintypes.BOOL
    u32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int,
                                 ctypes.c_int, ctypes.c_int, ctypes.c_uint]
    u32.SetWindowPos.restype = wintypes.BOOL
    u32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    u32.AttachThreadInput.restype = wintypes.BOOL
    u32.keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, ctypes.c_uint, ctypes.c_size_t]
    k32.GetCurrentThreadId.restype = wintypes.DWORD
    k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.CloseHandle.argtypes = [wintypes.HANDLE]
    k32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                               ctypes.POINTER(wintypes.DWORD)]
    k32.QueryFullProcessImageNameW.restype = wintypes.BOOL

    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    SW_RESTORE = 9
    SW_SHOW = 5
    HWND_TOPMOST = wintypes.HWND(-1)
    HWND_NOTOPMOST = wintypes.HWND(-2)
    SWP_NOSIZE = 0x0001
    SWP_NOMOVE = 0x0002
    SWP_SHOWWINDOW = 0x0040

DEFAULT_WINDOW_EXE = 'deepseek harness.exe'


def parse_args(argv):
    action = 'state'
    exe = DEFAULT_WINDOW_EXE
    show_request = ''
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg in ('state', 'raise'):
            action = arg
        elif arg == '--exe' and index + 1 < len(argv):
            exe = argv[index + 1]
            index += 1
        elif arg == '--show-request' and index + 1 < len(argv):
            show_request = argv[index + 1]
            index += 1
        index += 1
    return action, exe, show_request


def exe_name(pid):
    handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ''
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(len(buf))
        if k32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)):
            return os.path.basename(buf.value)
        return ''
    finally:
        k32.CloseHandle(handle)


def find_window(exe):
    best = None
    best_area = -1
    wanted = exe.lower()

    def callback(hwnd, _lparam):
        nonlocal best, best_area
        cls = ctypes.create_unicode_buffer(256)
        u32.GetClassNameW(hwnd, cls, len(cls))
        if cls.value != 'Chrome_WidgetWin_1':
            return True
        length = u32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        pid = wintypes.DWORD()
        u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if exe_name(pid.value).lower() != wanted:
            return True
        rect = wintypes.RECT()
        u32.GetWindowRect(hwnd, ctypes.byref(rect))
        area = max(0, rect.right - rect.left) * max(0, rect.bottom - rect.top)
        if area > best_area:
            best_area = area
            best = hwnd
        return True

    u32.EnumWindows(EnumWindowsProc(callback), 0)
    return best or wintypes.HWND(0)


def state_of(hwnd):
    if not hwnd or not int(hwnd):
        return 'hidden'
    if not u32.IsWindowVisible(hwnd) or u32.IsIconic(hwnd):
        return 'hidden'
    return 'foreground' if hwnd == u32.GetForegroundWindow() else 'visible'


def bring_foreground(hwnd, flags):
    # Briefly topmost lifts the window even when Windows refuses a focus change;
    # then the normal z-order resumes and the thread-attach unlock lets it activate.
    u32.SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags)
    u32.SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags)
    fg = u32.GetForegroundWindow()
    fg_pid = wintypes.DWORD()
    fg_thread = u32.GetWindowThreadProcessId(fg, ctypes.byref(fg_pid)) if fg else 0
    target_pid = wintypes.DWORD()
    target_thread = u32.GetWindowThreadProcessId(hwnd, ctypes.byref(target_pid))
    current = k32.GetCurrentThreadId()
    attached_fg = bool(fg_thread and fg_thread != current and u32.AttachThreadInput(current, fg_thread, True))
    attached_target = bool(target_thread != current and u32.AttachThreadInput(current, target_thread, True))
    try:
        u32.keybd_event(0x12, 0, 0, 0)  # Alt down/up: unlock SetForegroundWindow
        u32.keybd_event(0x12, 0, 2, 0)
        u32.BringWindowToTop(hwnd)
        u32.SetForegroundWindow(hwnd)
    finally:
        if attached_target:
            u32.AttachThreadInput(current, target_thread, False)
        if attached_fg:
            u32.AttachThreadInput(current, fg_thread, False)


def force_foreground(hwnd):
    """Lift a window that is already visible (covered by another app)."""
    if not hwnd or not int(hwnd):
        return
    if u32.IsIconic(hwnd):
        u32.ShowWindow(hwnd, SW_RESTORE)
    u32.ShowWindow(hwnd, SW_SHOW)
    bring_foreground(hwnd, SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW)


def activate_foreground(hwnd):
    """Activate a window Electron already showed: no ShowWindow / SWP_SHOWWINDOW.

    Win32 ShowWindow(SW_SHOW) on a hidden Electron window marks it visible without
    repainting it (white window); for that path the window is revealed only by
    Electron's own window.show() via the show request.
    """
    if not hwnd or not int(hwnd):
        return
    if u32.IsIconic(hwnd):
        u32.ShowWindow(hwnd, SW_RESTORE)
    bring_foreground(hwnd, SWP_NOSIZE | SWP_NOMOVE)


def write_show_request(path):
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fh:
        fh.write(time.strftime('%Y-%m-%dT%H:%M:%S%z'))


def main():
    if os.name != 'nt':
        print(json.dumps({'ok': False, 'error': 'window-control.py is Windows-only'}))
        return
    action, exe, show_request = parse_args(sys.argv[1:])
    hwnd = find_window(exe)
    state = state_of(hwnd)
    if action == 'raise' and hwnd and int(hwnd):
        if state == 'hidden':
            if show_request:
                try:
                    write_show_request(show_request)
                except OSError:
                    pass
            if u32.IsIconic(hwnd):
                u32.ShowWindow(hwnd, SW_RESTORE)
            deadline = time.monotonic() + 4.5
            while time.monotonic() < deadline:
                time.sleep(0.1)
                if not u32.IsIconic(hwnd) and u32.IsWindowVisible(hwnd):
                    break
            now_state = state_of(hwnd)
            if now_state in ('visible', 'foreground'):
                # Electron's window.show() revealed it. Ask the shell to show()/focus()
                # once more shortly after, then only activate the already visible window.
                time.sleep(0.35)
                if show_request:
                    try:
                        write_show_request(show_request)
                    except OSError:
                        pass
                if now_state != 'foreground':
                    activate_foreground(hwnd)
            else:
                # Still hidden: leave it to Electron, retry the request once.
                time.sleep(0.35)
                if show_request:
                    try:
                        write_show_request(show_request)
                    except OSError:
                        pass
        else:
            force_foreground(hwnd)
        time.sleep(0.15)
        state = state_of(hwnd)
    print(json.dumps({'ok': bool(hwnd and int(hwnd)), 'state': state, 'handle': int(hwnd or 0)}))


if __name__ == '__main__':
    main()
