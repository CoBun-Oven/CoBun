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
# Exact canvas (#fffefb light / #191715 dark), matched with macOS and Windows.
WARM_CANVAS = {
    False: (255 / 255.0, 254 / 255.0, 251 / 255.0, 1.0),
    True: (25 / 255.0, 23 / 255.0, 21 / 255.0, 1.0),
}
WARM_HEX = {False: "#fffefb", True: "#191715"}


def workspace_origin(url):
    """Accept only a complete handoff from the child process we started."""
    match = HANDOFF.fullmatch(url) if isinstance(url, str) else None
    if match and int(match[2]) <= 65535:
        return match[1]
    return None


def destination(url, origin, clicked, subframe=False):
    if not url or not origin or any(ord(c) < 32 for c in url):
        return "deny"
    if subframe and not clicked and url == "about:srcdoc":
        return "subframe"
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


def prefers_dark_from_settings(prefer_dark_prop, theme_name, portal_scheme=None):
    """Resolve system dark mode from freedesktop portal color-scheme and GTK settings."""
    if portal_scheme == 1:
        return True
    if portal_scheme == 2:
        return False
    if prefer_dark_prop:
        return True
    return isinstance(theme_name, str) and "dark" in theme_name.lower()


def resolve_desktop_theme(theme, system_dark):
    if theme == "dark":
        return True
    if theme == "light":
        return False
    return bool(system_dark)


def parse_desktop_mode_theme(payload):
    """Extract a validated theme preference ('dark', 'light', 'system') from WebUI messages."""
    data = payload
    if isinstance(payload, str):
        try:
            data = json.loads(payload)
        except (ValueError, RecursionError):
            return None
    if not isinstance(data, dict):
        return None
    theme = data.get("theme")
    return theme if theme in ("dark", "light", "system") else None


def canvas_css(dark):
    return f"window.cobun-desktop {{ background-color: {WARM_HEX[bool(dark)]}; }}"


def _read_portal_color_scheme(Gio, GLib):
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        result = bus.call_sync(
            "org.freedesktop.portal.Desktop",
            "/org/freedesktop/portal/desktop",
            "org.freedesktop.portal.Settings",
            "Read",
            GLib.Variant("(ss)", ("org.freedesktop.appearance", "color-scheme")),
            GLib.VariantType("(v)"),
            Gio.DBusCallFlags.NONE,
            150,
            None,
        )
        inner = result.get_child_value(0).get_variant()
        if inner.get_type_string() == "v":
            inner = inner.get_variant()
        return int(inner.unpack())
    except Exception:
        return None


def launch(smoke):
    import gi
    gi.require_version("Gtk", "4.0")
    gi.require_version("WebKit", "6.0")
    from gi.repository import Gdk, Gio, GLib, Gtk, WebKit

    class Desktop(Gtk.Application):
        def __init__(self):
            super().__init__(application_id="cool.cnb.cobun.Desktop",
                             flags=Gio.ApplicationFlags.NON_UNIQUE if smoke else Gio.ApplicationFlags.FLAGS_NONE)
            self.service = self.origin = self.window = self.view = None
            self.css_provider = None
            self.system_dark = False
            self.initial_gtk_prefer_dark = None
            self.theme_preference = "system"
            self.failed = self.checked = False
            self.buffer = bytearray()
            self.restarts = 0

        def _detect_system_dark(self):
            settings = Gtk.Settings.get_default()
            prefer_dark = False
            theme_name = ""
            if settings is not None:
                try:
                    prefer_dark = bool(settings.get_property("gtk-application-prefer-dark-theme"))
                    self.initial_gtk_prefer_dark = prefer_dark
                except Exception:
                    pass
                try:
                    theme_name = settings.get_property("gtk-theme-name") or ""
                except Exception:
                    pass
            portal_scheme = None if smoke else _read_portal_color_scheme(Gio, GLib)
            return prefers_dark_from_settings(prefer_dark, theme_name, portal_scheme)

        def _apply_appearance(self):
            dark = resolve_desktop_theme(self.theme_preference, self.system_dark)
            if self.css_provider is not None:
                css = canvas_css(dark)
                try:
                    if hasattr(self.css_provider, "load_from_string"):
                        self.css_provider.load_from_string(css)
                    else:
                        self.css_provider.load_from_data(css.encode("utf-8"))
                except Exception:
                    pass
            if self.view is not None:
                rgba = Gdk.RGBA()
                rgba.red, rgba.green, rgba.blue, rgba.alpha = WARM_CANVAS[dark]
                try:
                    self.view.set_background_color(rgba)
                except Exception:
                    pass
            settings = Gtk.Settings.get_default()
            if settings is not None:
                try:
                    if self.theme_preference in ("dark", "light"):
                        settings.set_property("gtk-application-prefer-dark-theme", dark)
                    elif self.initial_gtk_prefer_dark is not None:
                        settings.set_property("gtk-application-prefer-dark-theme", self.initial_gtk_prefer_dark)
                except Exception:
                    pass

        def do_activate(self):
            if self.window:
                self.window.present()
                return
            self.system_dark = self._detect_system_dark()
            self.window = Gtk.ApplicationWindow(application=self, title="CoBun")
            self.window.set_default_size(1180, 780)
            self.window.set_size_request(680, 460)
            self.window.set_icon_name("cobun-desktop")
            self.window.add_css_class("cobun-desktop")
            display = self.window.get_display()
            if display is not None:
                self.css_provider = Gtk.CssProvider()
                Gtk.StyleContext.add_provider_for_display(
                    display, self.css_provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
            self._apply_appearance()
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
                return False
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
                    try:
                        self.service.stdout.close()
                    except OSError:
                        pass
                    self.open_workspace(url)
                    return False
            return True

        def open_workspace(self, url):
            view = WebKit.WebView()
            self.view = view
            settings = view.get_settings()
            settings.set_enable_developer_extras(False)
            settings.set_user_agent_with_application_details("CoBunLinux", "1")
            if hasattr(settings, "set_enable_back_forward_navigation_gestures"):
                settings.set_enable_back_forward_navigation_gestures(False)
            try:
                ucm = view.get_user_content_manager()
                if ucm is not None:
                    try:
                        ucm.register_script_message_handler("cobunDesktopMode", None)
                    except TypeError:
                        ucm.register_script_message_handler("cobunDesktopMode")
                    ucm.connect("script-message-received::cobunDesktopMode", self.on_desktop_mode)
            except Exception:
                pass
            self._apply_appearance()
            view.connect("decide-policy", self.navigate)
            view.connect("permission-request", self.permission)
            view.connect("web-process-terminated", self.recover)
            if smoke:
                view.connect("load-changed", self.probe)
            self.window.set_child(view)
            view.load_uri(url)

        def on_desktop_mode(self, manager, value):
            if not self.view or not self.origin:
                return
            current = self.view.get_uri() or ""
            if not current.startswith(self.origin + "/"):
                return
            try:
                raw = value.to_json(0) if hasattr(value, "to_json") else None
            except Exception:
                return
            theme = parse_desktop_mode_theme(raw)
            if theme is None:
                return
            self.theme_preference = theme
            self._apply_appearance()

        def permission(self, view, request):
            request.deny()
            return True

        def navigate(self, view, decision, kind):
            if kind == WebKit.PolicyDecisionType.RESPONSE:
                return False
            action = decision.get_navigation_action()
            url = action.get_request().get_uri()
            current_uri = view.get_uri() or ""
            is_srcdoc_subframe = (
                kind == WebKit.PolicyDecisionType.NAVIGATION_ACTION
                and url == "about:srcdoc"
                and bool(self.origin)
                and current_uri.startswith(self.origin + "/")
            )
            target = destination(
                url, self.origin, action.is_user_gesture(), subframe=is_srcdoc_subframe
            )
            if target in ("workspace", "subframe") and kind == WebKit.PolicyDecisionType.NAVIGATION_ACTION:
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
            if child.stdout and not child.stdout.closed:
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
