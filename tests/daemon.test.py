#!/usr/bin/python3 -IS
"""Exercises the helper's request handling. No monitor and no real bus is touched."""
import importlib.util
import io
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.dont_write_bytecode = True      # leave no cache folder behind in the checkout
spec = importlib.util.spec_from_file_location("daemon", os.path.join(ROOT, "bin", "daemon.py"))
daemon = importlib.util.module_from_spec(spec)
spec.loader.exec_module(daemon)

scratch = tempfile.mkdtemp(prefix="ddc-brightness-test.")
daemon.SOCKET = os.path.join(scratch, "test.sock")
daemon.SETTLE_DELAY = 0.05        # the real value is a quarter of a second
daemon.NOTICE_INTERVAL = 1.2      # the real value is ten minutes

held = {}           # what each fake monitor shows at the moment: bus -> value
writes = []         # every write the helper attempted: (bus, value, feature, time)
notices = []        # every notification text the helper handed to the desktop
losing = set()      # buses that accept a write and then ignore it, as a real one was seen to do
unreadable = set()  # buses whose value cannot be read back at all
failing = set()     # buses whose read fails with an error message


def fake_write(self, feature, value):
    if self.bus >= 90:
        raise FileNotFoundError          # no such bus
    writes.append((self.bus, value, feature, time.monotonic()))
    if self.bus in losing:
        held.setdefault(self.bus, 50)    # ignores the write and keeps showing its old value
    else:
        held[self.bus] = value


def fake_run(command, **_):
    """Stands in for `ddcutil getvcp` when the helper confirms the last value,
    and for `notify-send` when it tells the user about a monitor."""
    if command[0] != "/usr/bin/ddcutil":
        notices.append(command[-1])
        return subprocess.CompletedProcess(command, 0)
    bus = int(command[command.index("--bus") + 1])
    feature = int(command[3], 16)
    if bus in failing:
        return subprocess.CompletedProcess(
            command, 1, stdout=f"Getting value failed for feature {feature}, rc=-2\n", stderr="")
    value = held.get(bus)
    if value is None or bus in unreadable:
        return subprocess.CompletedProcess(command, 1, stdout="", stderr="")
    return subprocess.CompletedProcess(command, 0, stdout=f"VCP {feature:02X} C {value} 100\n", stderr="")


failures = 0


# the helper's log lines are swallowed below; an unexpected error in this test must not be
sys.excepthook = lambda kind, error, where: traceback.print_exception(kind, error, where, file=sys.__stderr__)


def check(name, actual, expected):
    global failures
    if actual == expected:
        print(f"PASS  {name}")
    else:
        failures += 1
        print(f"FAIL  {name}\n      got      {actual!r}\n      expected {expected!r}")


# reading a value back: only ddcutil's one-line answer counts as a value
def ddcutil_said(text, code):
    subprocess.run = lambda command, **_: subprocess.CompletedProcess(command, code, stdout=text, stderr="")
    return daemon.Monitor(1).read_back(0x10)


check("a plain answer is understood", ddcutil_said("VCP 10 C 70 100\n", 0), 70)
check("an error message is not a value", ddcutil_said("Getting value failed for feature 10, rc=-2\n", 1), None)
check("a failure line is not a value", ddcutil_said("DDC communication failed\n", 1), None)
check("a failed ddcutil is not trusted, even with a plain line", ddcutil_said("VCP 10 C 70 100\n", 1), None)


def times_out(command, **_):
    raise subprocess.TimeoutExpired(command, 3)


subprocess.run = times_out
check("no answer at all is not a value", daemon.Monitor(1).read_back(0x10), None)

daemon.Monitor._write_packet = fake_write
daemon.subprocess.run = fake_run
quiet = io.StringIO()
sys.stderr = quiet                  # the helper's own log lines are collected, not shown
threading.Thread(target=daemon.main, daemon=True).start()
deadline = time.monotonic() + 5
while not os.path.exists(daemon.SOCKET) and time.monotonic() < deadline:
    time.sleep(0.01)


def ask(request):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(5)
        connection.connect(daemon.SOCKET)
        connection.sendall(request)
        return connection.makefile("rb").readline()


def checksum_is_zero(feature, value):
    total = 0
    for byte in daemon.set_vcp_packet(feature, value):
        total ^= byte
    return total == 0


# what goes over the wire
check("packet for brightness 90", daemon.set_vcp_packet(0x10, 90),
      bytes([0x51, 0x84, 0x03, 0x10, 0x00, 0x5A, 0x9C]))
check("packet for backlight level 0x120", daemon.set_vcp_packet(0x6B, 0x120),
      bytes([0x51, 0x84, 0x03, 0x6B, 0x01, 0x20, 0x9C]))
check("checksum cancels the whole packet", all(checksum_is_zero(f, v) for f in (0x10, 0x6B)
                                                for v in (0, 1, 37, 100, 255, 256, 65535)), True)

# requests
check("valid request is accepted", ask(b"SET 12 16 90\n"), b"OK\n")
check("and reaches the monitor", writes[-1][:3], (12, 90, 16))
check("feature 0xD6 (power mode) is refused", ask(b"SET 12 214 1\n"), b"ERR unsupported feature\n")
check("a value beyond 16 bits is refused", ask(b"SET 12 16 70000\n"), b"ERR unsupported feature\n")
check("nonsense is refused", ask(b"garbage\n"), b"ERR bad request\n")
check("a negative value is refused", ask(b"SET 12 16 -5\n"), b"ERR bad request\n")
check("refused requests never reach a monitor", len(writes), 1)
check("a bus that does not exist is reported", ask(b"SET 99 16 50\n"),
      b"ERR monitor did not acknowledge\n")

# spacing
before = len(writes)
started = time.monotonic()
ask(b"SET 13 16 70\n")
check("another monitor is not held up by the previous write",
      time.monotonic() - started < daemon.MIN_WRITE_INTERVAL, True)
first = writes[-1][3]
ask(b"SET 13 16 71\n")
check("two writes to one monitor keep their distance",
      writes[-1][3] - first >= daemon.MIN_WRITE_INTERVAL - 0.002, True)
check("both were written", len(writes) - before, 2)

# a monitor that accepts every write and ignores it
losing.add(14)
told = len(notices)
ask(b"SET 14 16 60\n")
time.sleep(0.6)
attempts = [write for write in writes if write[0] == 14]
check("the value is written again, but not endlessly", len(attempts), 3)
check("with the same value each time", sorted({write[1] for write in attempts}), [60])
check("and the user is told about it", len(notices) - told, 1)
check("in a message that names the value the monitor keeps showing",
      "it stays at 50%" in (notices[-1] if notices else ""), True)
ask(b"SET 14 16 61\n")
time.sleep(0.6)
check("but not told again right away", len(notices) - told, 1)
time.sleep(0.8)
ask(b"SET 14 16 62\n")
time.sleep(0.6)
check("only after a while", len(notices) - told, 2)
losing.discard(14)
count = len(writes)
ask(b"SET 14 16 63\n")
time.sleep(0.4)
check("a value that sticks is left alone", len(writes) - count, 1)

# a check that gets no answer at all is treated like a lost write, but is not blamed on the monitor
told = len(notices)
unreadable.add(16)
ask(b"SET 16 16 40\n")
time.sleep(0.6)
check("no answer to the check: written again, but not endlessly",
      len([write for write in writes if write[0] == 16]), 3)
check("and not reported as a monitor that ignores writes", len(notices) - told, 0)

# the same for a read that fails with an error message, as on a bus another program is using
failing.add(17)
ask(b"SET 17 16 41\n")
time.sleep(0.6)
check("a failing read: written again, but not endlessly",
      len([write for write in writes if write[0] == 17]), 3)
check("and not reported either", len(notices) - told, 0)

# a newer value makes the pending check for an older one stale
losing.add(15)
ask(b"SET 15 16 61\n")
ask(b"SET 15 16 62\n")
time.sleep(0.8)
check("an older value is never repeated over a newer one",
      [write[1] for write in writes if write[0] == 15], [61, 62, 62, 62])

log = quiet.getvalue()
sys.stderr = sys.__stderr__
check("the log never shows a word of an error message as if it were a value", "(read for)" in log, False)
check("and says so when nothing could be read", "(read nothing readable)" in log, True)

os.remove(daemon.SOCKET)
os.rmdir(scratch)
print("\nALL PASSED" if not failures else f"\n{failures} FAILED")
sys.exit(1 if failures else 0)
