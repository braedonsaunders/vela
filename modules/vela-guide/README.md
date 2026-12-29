# Native channel guide

## Apple TV

The optional `GuideSurface` hosts a two-axis UICollectionView on tvOS. UIKit owns
focus, touch momentum, directional holds, scrolling and cell reuse. Focus targets
use a stable minute coordinate: vertical targets align across channel rows and
horizontal targets follow programme boundaries. Programme widths do not make an
edge click skip channels. Only eligible targets in the requested rectangle have
views; minute coordinates are virtual indices, not a view for every minute.

The existing asynchronous row renderer paints once per visible channel. Its
layers are composed behind the focus cells without placing passive Expo views
in UIKit's focus hierarchy (those views otherwise obscure focus candidates).
The native rail and ruler follow scrolling without per-frame JS callbacks.
Recycled rail views clear images, cancel old requests and check channel/URL
identity before accepting a completion. That identity also keys RN Expo Image.

Shared TypeScript owns programme facts, selection, cache, prefetch and playback.
Native focus and four-row/half-hour viewport buckets report back to it. Detail
updates settle after 250 ms; activation always uses the current native target.
Stable lineup metadata crosses the bridge once, independently of programme
updates. Visible row drawings and geometry use an opaque JSON prop decoded off
main, with generations rejecting stale decodes. Presentation updates coalesce
until a gesture settles. Native geometry retention is bounded to 256 channels.
Phones and web use the shared React Native guide.

The react-native-tvos hosting root retains an explicit preferred focus target.
Crossing into UIKit uses that root's public preferred-focus contract after view
attachment; initial props may precede attachment. Native focus restoration keeps
the selected time coordinate when listings arrive or the timeline origin moves.

Device diagnostics opt in with `EXPO_PUBLIC_VELA_GUIDE_DIAGNOSTICS=1`. Normal
Release builds leave this unset. The existing native display-link probe reports
UI callback intervals and missed opportunities, not GPU presentation timings.
Optional focus, motion, layout-query and drawing-update logs contain coordinates
and counts only. Apple player logs separately record display-criteria policy,
criteria changes, system mode-switch events and retained/first preview frames.

Row rasters carry the skin page and surface colours separately from the translucent
cell tint. A replacement keeps the previous raster and text until an atomic swap
when channel, origin and size match. Recycled geometry starts with the opaque
surface placeholder. The collection, rail and ruler also have explicit opaque
backgrounds; minute-wide focus targets remain transparent above these painted
layers, with UIKit background configuration updates disabled.

With diagnostics enabled, `[vela-guide-frame]` logs each display-link callback
through motion and 800 ms after the last drawing update. It includes row identity,
generation, bitmap readiness and placeholder alpha, plus cell focus, selection and
background configuration. These are UI state samples, not GPU presentation times.
Selecting an airing programme opens full screen immediately on all platforms;
browsing only changes details, and returning retains the selected programme/time.

## Android TV and Fire TV

Android TV uses a single Expo view with a hardware canvas. The focused view
handles D-pad and activation on the UI thread. A critically damped scroll
follows selection in the same band as the shared grid. Android focus search
and the toolbar's Down target enter the surface. Back belongs to the guide
page, and Up from the first channel requests the top navigation.

Lineup and listing payloads are decoded independently on a background executor.
The view keeps an ID index for the lineup and retains up to 256 rows of listing
geometry. It prepares text for the visible cells and rail in a bounded cache
before drawing. Glide loads logos for visible channels after motion settles.

Android reports at most one selection update per 100 ms and one viewport
update per 150 ms during a hold. Key release flushes the selection, and end of
motion flushes the viewport. Select uses the native selection at press time.
With guide diagnostics enabled, the VelaGuide log tag records key event and
canvas draw uptimes. The frame summary reports draws and the longest interval
between draws, in milliseconds.

The navigation math and event gates in `GuideNavigation.kt` use only Kotlin
types. The module follows the app's existing Expo Android setup.
