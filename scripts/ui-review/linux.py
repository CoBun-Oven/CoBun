"""Capture only the GTK content view on an isolated Ubuntu Actions display."""
import sys
import gi

gi.require_version("Gtk", "4.0")
gi.require_version("WebKit", "6.0")
from gi.repository import GLib, Gtk, WebKit

Gtk.init()
window = Gtk.Window(decorated=False, default_width=1200, default_height=780)
view = WebKit.WebView()
view.get_settings().set_user_agent_with_application_details("CoBunLinux", "1")
window.set_child(view)
window.present()
loop = GLib.MainLoop()


def respond(value):
    print("review:" + ("1" if value else "0"), flush=True)


def complete(sender, result, filename):
    try:
        if filename:
            texture = sender.get_snapshot_finish(result)
            respond(texture.save_to_png(filename))
        else:
            respond(sender.evaluate_javascript_finish(result).to_boolean())
    except GLib.Error:
        respond(False)


def request(source, condition):
    line = source.readline()
    if not line:
        loop.quit()
        return False
    action, value = line.rstrip("\n").split(" ", 1)
    if action == "open":
        view.load_uri(value)
        respond(True)
    elif action == "js":
        view.evaluate_javascript(value, -1, None, None, None, complete, None)
    elif action == "shot":
        view.get_snapshot(WebKit.SnapshotRegion.VISIBLE, WebKit.SnapshotOptions.NONE, None, complete, value)
    return True


GLib.io_add_watch(sys.stdin, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, request)
loop.run()
