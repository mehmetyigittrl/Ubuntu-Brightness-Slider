#!/usr/bin/python3 -IS
"""Keep-alive DDC/CI writer for the "Brightness control using ddcutil" GNOME extension.

The extension starts a fresh `ddcutil` for every slider step, and each start
spends 0.1-0.3 s querying the monitor before it writes. This daemon keeps the
monitor buses open and writes the value itself, so a step takes a few ms.
`ddcutil-fast` (next to this file) forwards the extension's `setvcp` calls here
and passes everything else to the real ddcutil.

Protocol: one line per connection, "SET <bus> <feature> <value>", answered
"OK" or "ERR <reason>".
"""
import fcntl
import os
import re
import socket
import subprocess
import sys
import threading
import time

I2C_SLAVE = 0x0703                # i2c-dev ioctl: select the chip that read()/write() talk to
DDC_CI_ADDRESS = 0x37             # standard DDC/CI monitor address
ALLOWED_FEATURES = {0x10, 0x6B}   # brightness, backlight level: nothing else goes through raw
MIN_WRITE_INTERVAL = 0.025         # s from the start of one write to the start of the next one
WRITE_RETRIES = 8
RETRY_DELAY = 0.01
SETTLE_DELAY = 0.25               # s of quiet before the last value is confirmed
VERIFY_ROUNDS = 2                 # bounded, so a value the monitor refuses can never loop
REQUEST = re.compile(rb"SET (\d{1,3}) (\d{1,3}) (\d{1,5})\n$")
SOCKET = os.path.join(os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}"),
                      "ddc-brightness-fast.sock")

monitors = {}
monitors_lock = threading.Lock()


def set_vcp_packet(feature, value):
    """DDC/CI 'Set VCP Feature': 0x51 0x84 0x03 <feature> <hi> <lo> <xor checksum>."""
    packet = bytes([0x51, 0x84, 0x03, feature, value >> 8, value & 0xFF])
    checksum = 0
    for byte in packet:
        checksum ^= byte
    return packet + bytes([checksum])


class Monitor:
    def __init__(self, bus):
        self.bus = bus
        self.fd = None
        self.lock = threading.Lock()
        self.last_write = 0.0
        self.generation = 0    # counts writes, so a pending confirmation can tell it is stale

    def _close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def _write_packet(self, feature, value):
        if self.fd is None:
            self.fd = os.open(f"/dev/i2c-{self.bus}", os.O_RDWR | os.O_CLOEXEC)
            try:
                fcntl.ioctl(self.fd, I2C_SLAVE, DDC_CI_ADDRESS)
            except OSError:
                self._close()
                raise
        os.write(self.fd, set_vcp_packet(feature, value))

    def set(self, feature, value):
        """Write a value; returns its generation number, or None if the monitor did not take it."""
        with self.lock:
            # spread writes out: the monitor needs time to apply each value
            time.sleep(max(0.0, self.last_write + MIN_WRITE_INTERVAL - time.monotonic()))
            return self._write_locked(feature, value)

    def _write_locked(self, feature, value):
        self.last_write = time.monotonic()
        for attempt in range(WRITE_RETRIES):
            try:
                self._write_packet(feature, value)
                break
            except FileNotFoundError:     # bus is gone: monitors replugged or machine just resumed
                self._close()
                return None
            except OSError:               # typically the monitor not acknowledging yet
                self._close()
                time.sleep(RETRY_DELAY)
        else:
            return None
        self.generation += 1
        return self.generation

    def confirm_later(self, feature, value, generation, rounds):
        timer = threading.Timer(SETTLE_DELAY, self._confirm, (feature, value, generation, rounds))
        timer.daemon = True
        timer.start()

    def _confirm(self, feature, value, generation, rounds):
        """Once the slider has settled, read the value back and repeat a write that was lost."""
        if self.generation != generation:
            return                          # a newer write happened; its own check will run
        try:
            read = subprocess.run(
                ["/usr/bin/ddcutil", "getvcp", "--brief", f"{feature:02X}", "--bus", str(self.bus)],
                capture_output=True, text=True, timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            return
        if self.generation != generation:
            return                          # a newer write raced with the read
        fields = read.stdout.split()
        if len(fields) >= 4 and fields[3] == str(value):
            return                          # already correct
        # a different value, or nothing readable: the write may have been lost
        with self.lock:
            if self.generation != generation or rounds <= 0:
                return
            seen = fields[3] if len(fields) >= 4 else "nothing readable"
            print(f"bus {self.bus}: value {value} did not stick (read {seen}), writing again",
                  file=sys.stderr, flush=True)
            generation = self._write_locked(feature, value)
        if generation:
            self.confirm_later(feature, value, generation, rounds - 1)


def handle(connection):
    with connection:
        connection.settimeout(2.0)
        try:
            request = connection.makefile("rb").readline(64)
        except OSError:
            return
        match = REQUEST.fullmatch(request)
        if match is None:
            reply = b"ERR bad request\n"
        else:
            bus, feature, value = map(int, match.groups())
            if feature not in ALLOWED_FEATURES or value > 0xFFFF:
                reply = b"ERR unsupported feature\n"
            else:
                with monitors_lock:
                    monitor = monitors.setdefault(bus, Monitor(bus))
                generation = monitor.set(feature, value)
                if generation is None:
                    reply = b"ERR monitor did not acknowledge\n"
                else:
                    monitor.confirm_later(feature, value, generation, VERIFY_ROUNDS)
                    reply = b"OK\n"
        try:
            connection.sendall(reply)
        except OSError:
            pass


def main():
    if os.path.exists(SOCKET):
        try:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
                probe.connect(SOCKET)
            sys.exit(f"another instance is already listening on {SOCKET}")
        except OSError:
            os.remove(SOCKET)           # left over from a previous run
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET)
    os.chmod(SOCKET, 0o600)
    server.listen(8)
    print(f"listening on {SOCKET}", file=sys.stderr, flush=True)
    while True:
        connection, _ = server.accept()
        threading.Thread(target=handle, args=(connection,), daemon=True).start()


if __name__ == "__main__":
    main()
