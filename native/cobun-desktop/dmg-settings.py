import os
import subprocess

# Finder owns both draggable items and their localized labels.
# HFS+ layout affects the compression boundaries of every later file.
# Fix the scratch volume geometry and lay out the large stable runtime first.
size = "384m"
files = []


def create_hook(mount_point, options):
    source = defines["app"]
    target = os.path.join(mount_point, "CoBun.app")

    def copy_item(relative):
        subprocess.run(["/usr/bin/ditto", os.path.join(source, relative),
                        os.path.join(target, relative)], check=True)

    os.makedirs(os.path.join(target, "Contents/MacOS"))
    copy_item("Contents/MacOS/node")
    for folder, skip in [("Contents/MacOS", "node"), ("Contents", "MacOS"), ("", "Contents")]:
        for name in sorted(os.listdir(os.path.join(source, folder))):
            if name != skip:
                copy_item(os.path.join(folder, name))
    subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", target], check=True)


symlinks = {"Applications": "/Applications"}
format = "UDZO"
width, artwork_height = 800, 400
inset, row = 258, 150
# WindowBounds describes the outer Finder frame. On macOS with the path
# bar visible, the title and path bars sit outside the 800 x 400 artwork.
title_bar, path_bar = 32, 28
window_rect = ((160, 180), (width, artwork_height + title_bar + path_bar))
icon_size = 88
text_size = 14
icon_locations = {"CoBun.app": (inset, row), "Applications": (width - inset, row)}

# dmgbuild combines the 1x and @2x siblings into one multi-resolution TIFF.
background = os.path.join(defines["work"], "installer.png")
subprocess.run([
    "xcrun", "swift", defines["renderer"], background, str(width), str(artwork_height), str(row)
], check=True)
