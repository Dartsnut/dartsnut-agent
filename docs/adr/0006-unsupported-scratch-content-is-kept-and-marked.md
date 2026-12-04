# 0006 — Unsupported content is kept and marked, not stripped

Supersedes 0003.

A third-party `.sb3` opened in the app is never rewritten to remove content the engine cannot run. The editor draws the whole project at `scratch-blocks`' own shapes and colours — every block the file carries, including extension opcodes, key hats and microphone hats — and gives each block the engine does not implement a **noop mark**: a warning tint and a one-line reason. The palette offers only supported blocks, so the editor cannot author a block that will not run; the canvas shows whatever the file already holds, so a ported project reads as what it is.

*Considered options:* strip at open behind a backup (0003, superseded — it rewrote a user's file to suit a reader, and the backup then had to be excluded from every archive, every path guard and every deploy, forever); refuse projects carrying unsupported content (rejected — most real projects carry something, and refusing tells the author nothing they can act on); hide unsupported blocks from the canvas (rejected — a script drawn with gaps in it teaches the wrong reason for why it does not run).

*Consequences:* the vocabulary becomes a statement about what the engine runs, not a gate on what may be opened. Unsupported blocks stay byte-for-byte in the project on save, so a project opened here and reopened in Scratch loses nothing. The deploy archive ships the workspace as it is; there is no backup directory to exclude (#34). Marking needs the vocabulary inside the renderer, so the generated artifact reaches TypeScript as well as the engine's table (#33). Running a project with noop blocks is not silent: the emulator status names them once per run (#37).

The manifest crosses into the editor as JSON text. Its `blocks` object order is significant because Scratch starts hats in that order. A read through a sorted JSON map can change the order of scripts on the next save, even when those scripts were untouched.

The scripts pane shows the noop reason whenever the selected sprite or stage has unsupported authored blocks. The legend sits above the scrolling scripts, and each affected block retains its own mark.
