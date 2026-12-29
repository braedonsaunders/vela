#pragma once

#include "../../common/Surface.h"

#include <memory>
#include <optional>
#include <vector>

namespace vela::controls {

using native::DrawSink;
using native::Key;

enum class Part { Timeline, Button, Volume, Layer };

struct Event {
    enum class Type { Commit, Preview, Focus, Press, Volume };
    enum class Phase { Begin, Move, End, Cancel };
    Type type;
    std::string session;
    std::string id;
    int64_t source = 0;
    int request = 0;
    std::optional<double> seconds;
    double value = 0;
    Phase phase = Phase::End;
    bool focused = false;
};

struct Sprite {
    // Coordinates are in drawing pixels. Source rectangle uses normalized
    // sheet coordinates and must be cropped by the renderer.
    float x, y, width, height;
    float left, top, right, bottom;
    std::string_view key;
};

struct ControlsEngine {
    explicit ControlsEngine(Part part) noexcept;
    ~ControlsEngine();
    ControlsEngine(const ControlsEngine&) = delete;
    ControlsEngine& operator=(const ControlsEngine&) = delete;

    void setModel(std::string_view json) noexcept;
    void setClock(std::string_view json, int64_t ns) noexcept;
    void setSnapshotUnavailable(int64_t ns) noexcept;
    void setPreview(std::string_view json) noexcept;
    std::string_view spriteUri() const noexcept;
    std::optional<Sprite> sprite() const noexcept;
    void setSize(float width, float height, float density) noexcept;
    void setEnabled(bool enabled, int64_t ns) noexcept;
    void setRtl(bool rtl) noexcept;
    void focus(bool focused, int64_t ns) noexcept;
    bool key(Key key, bool down, int64_t ns) noexcept;
    // Position is local to the view, normalized to its width.
    bool pointer(double fraction, Event::Phase phase, int64_t ns) noexcept;
    void activate(int64_t ns) noexcept;
    void accessibilityStep(int direction, int64_t ns) noexcept;
    bool advance(int64_t ns) noexcept;
    bool needsFrame(int64_t ns) const noexcept;
    void draw(DrawSink& sink) noexcept;
    void drawTooltip(DrawSink& sink, float x, float y, float maxWidth) noexcept;
    std::vector<Event> takeEvents() noexcept;
    std::string_view accessibilityLabel() const noexcept;
    bool filledFace() const noexcept;
    bool previewing() const noexcept;
    bool wantsTooltip(int64_t ns) const noexcept;

private:
    struct State;
    std::unique_ptr<State> state;
};

} // namespace vela::controls
