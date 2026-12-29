# SPDX-License-Identifier: AGPL-3.0
"""A terminal for tests: runs a command in one of its own, 90 letters wide, hands on what comes out of it, and presses Ctrl+C once a text has come.
Ends with the command's result. The one for Windows is console.cpp.

  python3 tests/terminal.py TEXT PROGRAM [WORDS]      TEXT: "" for none
"""
import fcntl, os, pty, struct, sys, termios

text = sys.argv[1].encode(); pid, terminal = pty.fork()
if not pid: os.execvp(sys.argv[2], sys.argv[2:])
fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("4H", 30, 90, 0, 0)); seen = b""
while True:
    try: b = os.read(terminal, 65536)
    except OSError: break  # so Linux says that it has ended
    if not b: break
    os.write(1, b); seen += b
    if text and text in seen: text = b""; os.write(terminal, b"\x03")
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) % 256)
