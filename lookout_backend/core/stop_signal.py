"""A graceful stop for detector processes: the stop file.

Run Detection's Stop used to kill the detector outright. On a LIVE run the
evidence clips are encoded on a background writer AFTER the alert row exists
(a clip of the camera's 2560x1440 feed takes from seconds to minutes), so a
kill threw away every clip still queued -- ALT-0868's was lost two seconds
before its turn. Every watch_* command already shuts down properly on Ctrl+C:
it stops detecting, drains its post-roll clips and waits for the writer
(watch_merged, watch_disposal; _incidents.flush_clip_jobs also runs at exit).

So Stop now asks instead of killing. The web server creates the file named by
LOOKOUT_STOP_FILE; the detector notices within half a second and raises
KeyboardInterrupt in its own main thread -- exactly what Ctrl+C does -- and the
existing shutdown path runs. The server still kills the process if it has not
exited after a deadline, so a stuck encode cannot keep a run alive.

A file, not a signal: on Windows a child started without its own console has
no reliable way to receive Ctrl+C from the parent, and a file needs no change
to how the process is launched.
"""
import _thread
import os
import sys
import threading
import time

ENV = "LOOKOUT_STOP_FILE"
POLL_SECONDS = 0.5

_installed = False


def install():
    """Start watching for the stop file, if this process was given one.
    Idempotent; a no-op for every process launched without LOOKOUT_STOP_FILE
    (the web server itself, tests, a command run by hand)."""
    global _installed
    path = os.environ.get(ENV, "").strip()
    if _installed or not path:
        return
    _installed = True

    def watch():
        while True:
            if os.path.exists(path):
                print("Stop requested -- ending detection and finishing the "
                      "evidence clips still queued.", flush=True)
                sys.stdout.flush()
                _thread.interrupt_main()
                return
            time.sleep(POLL_SECONDS)

    threading.Thread(target=watch, daemon=True, name="stop-file").start()


def request(path):
    """Create the stop file (the server's side). Never raises."""
    try:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(str(time.time()))
        return True
    except OSError:
        return False
