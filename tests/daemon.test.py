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

ROOT = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
sys.dont_write_bytecode = True      # leave no cache folder behind in the checkout
spec = importlib.util.spec_from_file_location("daemon", os.path.join(ROOT, "bin", "daemon.py"))
daemon = importlib.util.module_from_spec(spec)
spec.loader.exec_module(daemon)

scratch = tempfile.mkdtemp(prefix="ddc-brightness-test.")
daemon.SOCKET = os.path.join(scratch, "test.sock")
daemon.SETTLE_DELAY = 0.05        # the real value is a quarter of a second

held = {}          # what each fake monitor shows at the moment: bus -> value
writes = []        # every write the helper attempted: (bus, value, feature, time)
losing = set()     # buses that accept a write and then ignore it, as a real one was seen to do
unreadable = set() # buses whose value cannot be read back at all


def fake_write(self, feature, value):
    if self.bus >= 90:
        raise FileNotFoundError          # no such bus
    writes.append((self.bus, value, feature, time.monotonic()))
    if self.bus in losing:
        held.setdefault(self.bus, 50)    # ignores the write and keeps showing its old value
    else:
        held[self.bus] = value


def fake_read(command, **_):
    """Stands in for `ddcutil getvcp` when the helper confirms the last value."""
    bus = int(command[command.index("--bus") + 1])
    feature = int(command[3], 16)
    value = held.get(bus)
    text = "" if value is None or bus in unreadable else f"VCP {feature:02X} C {value} 100\n"
    return subprocess.CompletedProcess(command, 0, stdout=text, stderr="")


daemon.Monitor._write_packet = fake_write
daemon.subprocess.run = fake_read

quiet = io.StringIO()
sys.stderr = quiet                  # the helper's own log lines are collected, not shown
threading.Thread(target=daemon.main, daemon=True).start()
deadline = time.monotonic() + 5
while not os.path.exists(daemon.SOCKET) and time.monotonic() < deadline:
    time.sleep(0.01)

failures = 0


def check(name, actual, expected):
    global failures
    if actual == expected:
        print(f"PASS  {name}")
    else:
        failures += 1
        print(f"FAIL  {name}\n      got      {actual!r}\n      expected {expected!r}")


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

# a value that the monitor accepts but ignores
losing.add(14)
ask(b"SET 14 16 60\n")
time.sleep(0.6)
attempts = [write for write in writes if write[0] == 14]
check("is written again, but not endlessly", len(attempts), 3)
check("with the same value each time", sorted({write[1] for write in attempts}), [60])
losing.discard(14)
count = len(writes)
ask(b"SET 14 16 63\n")
time.sleep(0.4)
check("a value that sticks is left alone", len(writes) - count, 1)

# a newer value makes the pending check for an older one stale
losing.add(15)
ask(b"SET 15 16 61\n")
ask(b"SET 15 16 62\n")
time.sleep(0.8)
check("an older value is never repeated over a newer one",
      [write[1] for write in writes if write[0] == 15], [61, 62, 62, 62])

# a check that gets no answer at all is treated like a lost write
unreadable.add(16)
ask(b"SET 16 16 40\n")
time.sleep(0.6)
check("no answer to the check: written again, but not endlessly",
      len([write for write in writes if write[0] == 16]), 3)

sys.stderr = sys.__stderr__
os.remove(daemon.SOCKET)
os.rmdir(scratch)
print("\nALL PASSED" if not failures else f"\n{failures} FAILED")
sys.exit(1 if failures else 0)
