# Vela 0.3.2 for macOS

- Ether's windowed subtitles reload after seeking. If the server stays unavailable, Vela keeps the track selected and retries every 30 seconds after reporting the error. Entering a new subtitle window or selecting the track again retries immediately. Turning subtitles off clears a visible cue while paused.
- macOS now uses AetherEngine 7.78, matching iOS and tvOS. The update from 7.70 also changes AC-3 and E-AC-3 dynamic range control, inverse telecine, VC-1 decoder threading, and seek and startup behavior.

## macOS release gate

- Play AC-3 audio and verify it starts and resumes after a seek. Exercise E-AC-3 and its dynamic range control when available.
- Play an NTSC telecined title if the lab has one. Check motion cadence and seek forward and back. Exercise VC-1 startup and seeks when a title is available.
- With an Ether windowed subtitle track, seek forward and back, turn it off while paused on a cue, then verify that a failed track stays selected and can be picked again.
