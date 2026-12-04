# Game playback on tvOS

Vela can browse game titles on tvOS. The host reports game playback unavailable
because tvOS has no supported WebView, so the shared title page hides Play.
[Apple Web Views guidance](https://developer.apple.com/design/human-interface-guidelines/web-views)

A future native player could bundle selected libretro cores and host them with
Metal, Core Audio and Game Controller. The initial core list would need a
license review, a save-state compatibility decision and benchmarks on each
Apple TV generation. Budget for interpreter or ahead-of-time code with no JIT
entitlement. Start with systems such as NES and Game Boy. Measure sustained
frame pacing, input latency and thermal behavior before advertising faster
3D systems. The A15-based third-generation Apple TV 4K is one useful
benchmark target.
[Apple TV 4K specifications](https://support.apple.com/en-us/111839)

Apple's App Review Guidelines §4.7 permit retro console and PC emulators to
offer downloadable games subject to the section's requirements. That needs
review alongside §2.5.2 on downloaded executable code and the developer
agreement. Bundled cores and owner-supplied ROMs give a concrete distribution
model to present for review. Remote emulation is another option, with server
compute and round-trip input latency to qualify separately.
[App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
