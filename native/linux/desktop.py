"""CoBun Linux desktop. The private session URL never appears on the command line."""

import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
HANDOFF = re.compile(r"(http://127\.0\.0\.1:([1-9][0-9]{0,4}))/#token=[A-Za-z0-9_-]{32,128}")


def workspace_origin(url):
    """Accept only a complete handoff from the child process we started."""
    match = HANDOFF.fullmatch(url) if isinstance(url, str) else None
    if match and int(match[2]) <= 65535:
        return match[1]
    return None


def destination(url, origin, clicked):
    if not url or not origin or any(ord(c) < 32 for c in url):
        return "deny"
    if url.startswith(origin + "/"):
        return "workspace"
    try:
        parsed = urlsplit(url)
        if (clicked and parsed.scheme in ("https", "http") and parsed.hostname
                and not parsed.username and not parsed.password and "\\" not in url
                and not parsed.fragment.startswith("token=")):
            return "external"
    except ValueError:
        pass
    return "deny"


def launch(smoke):
    import gi
    gi.require_version("Gtk", "4.0")
    gi.require_version("WebKit", "6.0")
    from gi.repository import Gio, GLib, Gtk, WebKit

    class Desktop(Gtk.Application):
        def __init__(self):
            super().__init__(application_id="cool.cnb.cobun.Desktop",
                             flags=Gio.ApplicationFlags.NON_UNIQUE if smoke else Gio.ApplicationFlags.FLAGS_NONE)
            self.service = self.origin = self.window = None
            self.failed = self.checked = False
            self.buffer = bytearray()
            self.restarts = 0

        def do_activate(self):
            if self.window:
                self.window.present()
                return
            self.window = Gtk.ApplicationWindow(application=self, title="CoBun")
            self.window.set_default_size(1180, 780)
            self.window.set_icon_name("cobun-desktop")
            spinner = Gtk.Spinner(spinning=True, halign=Gtk.Align.CENTER, valign=Gtk.Align.CENTER)
            self.window.set_child(spinner)
            self.window.present()
            try:
                self.start_service()
            except OSError:
                self.fail()

        def start_service(self):
            directory = Path(GLib.get_user_data_dir()) / "cobun" / "chats"
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            if directory.is_symlink() or directory.stat().st_uid != os.getuid():
                raise PermissionError()
            environment = {k: v for k, v in os.environ.items() if k not in (
                "NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED")}
            environment.update(COBUN_DESKTOP_HOST_PID=str(os.getpid()), COBUN_DESKTOP_RUNTIME="1")
            cli = ROOT / "node_modules/@cobun-oven/cobun/dist/index.js"
            self.service = subprocess.Popen(
                [ROOT / "node", ROOT / "launch.mjs", cli], cwd=directory, env=environment,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                start_new_session=True)
            fd = self.service.stdout.fileno()
            os.set_blocking(fd, False)
            GLib.io_add_watch(fd, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                              self.on_output)
            GLib.timeout_add_seconds(45, self.deadline)

        def on_output(self, fd, condition):
            try:
                chunk = os.read(fd, 8192)
            except BlockingIOError:
                return True
            if not chunk:
                return self.fail()
            if self.origin:
                return True
            self.buffer.extend(chunk)
            if len(self.buffer) > 65536:
                return self.fail()
            while b"\n" in self.buffer:
                line, _, self.buffer = self.buffer.partition(b"\n")
                try:
                    url = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                self.origin = workspace_origin(url)
                if self.origin:
                    self.buffer.clear()
                    self.open_workspace(url)
                    break
            return True

        def open_workspace(self, url):
            view = WebKit.WebView()
            view.get_settings().set_enable_developer_extras(False)
            view.get_settings().set_user_agent_with_application_details("CoBunLinux", "1")
            view.connect("decide-policy", self.navigate)
            view.connect("permission-request", self.permission)
            view.connect("web-process-terminated", self.recover)
            if smoke:
                view.connect("load-changed", self.probe)
            self.window.set_child(view)
            view.load_uri(url)

        def permission(self, view, request):
            request.deny()
            return True

        def navigate(self, view, decision, kind):
            if kind == WebKit.PolicyDecisionType.RESPONSE:
                return False
            action = decision.get_navigation_action()
            url = action.get_request().get_uri()
            target = destination(url, self.origin, action.is_user_gesture())
            if target == "workspace" and kind == WebKit.PolicyDecisionType.NAVIGATION_ACTION:
                return False
            decision.ignore()
            if target == "external":
                try:
                    Gio.AppInfo.launch_default_for_uri(url, None)
                except GLib.Error:
                    pass
            return True

        def recover(self, view, reason):
            if self.restarts >= 2 or smoke:
                return self.fail()
            self.restarts += 1
            view.reload()

        def probe(self, view, event):
            if event == WebKit.LoadEvent.FINISHED:
                self.check_connection(view)

        def check_connection(self, view):
            expression = "document.getElementById('connectionState')?.classList.contains('is-connected') === true"
            view.evaluate_javascript(expression, -1, None, None, None, self.checked_page)
            return False

        def checked_page(self, view, result):
            try:
                self.checked = view.evaluate_javascript_finish(result).to_boolean()
            except GLib.Error:
                self.checked = False
            if self.checked:
                self.quit()
            else:
                GLib.timeout_add(250, self.check_connection, view)

        def deadline(self):
            if not self.failed and (not self.origin or (smoke and not self.checked)):
                self.fail()
            return False

        def fail(self):
            self.failed = True
            if smoke:
                self.quit()
            else:
                self.window.set_child(Gtk.Label(label="CoBun could not connect. Close and reopen the app."))
            return False

        def stop_service(self):
            child = self.service
            if child is None:
                return
            child.stdout.close()
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()

    app = Desktop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, sig, app.quit)
    try:
        status = app.run([sys.argv[0]])
        return 1 if app.failed or (smoke and not app.checked) else status
    finally:
        app.stop_service()


if __name__ == "__main__":
    sys.exit(launch(sys.argv[1:] == ["--smoke-test"]))
