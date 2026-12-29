#include "ControlsEngine.h"
#include "../../common/Colour.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <functional>
#include <limits>
#include <new>
#include <utility>

namespace vela::controls {
namespace {

using guide::detail::Json;
using guide::detail::JsonReader;
using native::RGBA;
using native::TextAlign;
using native::colour;

constexpr double nsPerSecond = 1e9;
constexpr int64_t tapTime = 150000000;
constexpr int64_t previewDelay = 120000000;
constexpr int64_t releaseDelay = 650000000;
constexpr int64_t tooltipDelay = 600000000;
constexpr int64_t seekGrace = 2500000000;

bool horizontal(Key key) { return key == Key::Left || key == Key::Right; }

float positive(const Json& raw, const char* field, float fallback = 0) {
    return static_cast<float>(std::clamp(raw.get(field).numeric(fallback), 0., 10000.));
}

double seconds(const Json& raw, const char* field, double fallback = 0) {
    return std::clamp(raw.get(field).numeric(fallback), -1e10, 1e10);
}

int64_t serial(const Json& raw, const char* field, int64_t fallback = -1) {
    return static_cast<int64_t>(std::clamp(raw.get(field).numeric(fallback), -9e15, 9e15));
}

struct Segment { double start, end; RGBA ink; };

struct Model {
    std::string session, label, id, font, liveLabel, livePrefix, endsAt;
    int64_t source = -1;
    double back = 10, forward = 10, wallOffset = 0;
    float trackHeight = 30, labelHeight = 18, barThickness = 4, focusThickness = 6, radius = 7, fontSize = 16;
    float previewWidth = 240, face = 52, outlineWidth = 2, outlineOffset = 0, knob = 12, volume = 0;
    RGBA ink = 0xffffffff, secondary = 0xe0e0e0ff, accent = 0xadd7ffff, track = 0xffffff33,
         strong = 0xffffff55, page = 0x090b0eff, liveInk = 0xef4444ff, halo = 0xffffff44,
         popover = 0x141820ff, hover = 0xffffff22;
    bool live = false, tv = false, still = false, filled = false, selected = false, disabled = false, tooltip = false;
    std::vector<double> chapters;
    std::vector<Segment> segments;
};

Model modelFrom(const Json& raw, Part part) {
    Model m;
    m.label = raw.get("label").string;
    m.id = raw.get("id").string;
    m.session = raw.get("session").string;
    m.source = serial(raw, "source");
    m.font = raw.get("font").string;
    m.liveLabel = raw.get("liveLabel").string;
    m.livePrefix = raw.get("livePrefix").string;
    m.endsAt = raw.get("endsAt").string;
    m.live = raw.get("live").flag();
    m.tv = raw.get("tv").flag();
    m.still = raw.get("still").flag();
    m.filled = raw.get("filled").flag();
    m.selected = raw.get("selected").flag();
    m.disabled = raw.get("disabled").flag();
    m.tooltip = raw.get("tooltip").flag();
    m.back = std::clamp(seconds(raw, "back", 10), 0.1, 3600.);
    m.forward = std::clamp(seconds(raw, "forward", 10), 0.1, 3600.);
    m.wallOffset = seconds(raw, "wallOffset");
    m.trackHeight = positive(raw, "trackHeight", m.trackHeight);
    m.labelHeight = positive(raw, "labelHeight", m.labelHeight);
    m.barThickness = positive(raw, part == Part::Volume ? "track" : "barThickness", m.barThickness);
    m.focusThickness = positive(raw, "focusThickness", m.focusThickness);
    m.radius = positive(raw, part == Part::Button ? "radius" : "thumbRadius", m.radius);
    m.fontSize = positive(raw, "fontSize", m.fontSize);
    m.previewWidth = positive(raw, "previewWidth", m.previewWidth);
    m.face = positive(raw, "face", m.face);
    m.outlineWidth = positive(raw, "outlineWidth", m.outlineWidth);
    m.outlineOffset = static_cast<float>(std::clamp(raw.get("outlineOffset").numeric(), -1000., 1000.));
    m.knob = positive(raw, "knob", m.knob);
    m.volume = std::clamp(positive(raw, "level"), 0.f, 1.f);
    if (part == Part::Button) {
        m.font = raw.get("tooltipFont").string;
        m.fontSize = positive(raw, "tooltipSize", m.fontSize);
    }
    m.ink = colour(raw.get("ink"), m.ink);
    m.secondary = colour(raw.get("secondary"), m.secondary);
    m.accent = colour(raw.get("accent"), m.accent);
    m.track = colour(raw.get(part == Part::Volume ? "trackColor" : "track"), m.track);
    m.strong = colour(raw.get("strong"), m.strong);
    m.page = colour(raw.get("page"), m.page);
    m.liveInk = colour(raw.get("liveColor"), m.liveInk);
    m.halo = colour(raw.get("halo"), m.halo);
    m.popover = colour(raw.get("popover"), m.popover);
    m.hover = colour(raw.get("hover"), m.hover);
    for (const auto& mark : raw.get("marks").array) {
        if (mark.kind == Json::Kind::Number) m.chapters.push_back(mark.number);
    }
    std::sort(m.chapters.begin(), m.chapters.end());
    for (const auto& segment : raw.get("segments").array) {
        const auto& parts = segment.array;
        if (parts.size() == 3 && parts[1].number > parts[0].number) {
            m.segments.push_back({parts[0].number, parts[1].number, colour(parts[2], m.accent)});
        }
    }
    return m;
}

struct Clock {
    int64_t seek = -1, anchor = 0;
    double position = 0, duration = 0, bufferStart = 0, bufferEnd = 0, liveStart = 0, liveEdge = 0, speed = 1, wall = 0;
    int zoneMinutes = 0;
    bool moving = false;
};

struct Sheet {
    std::string uri, key;
    int columns = 0, rows = 0, column = 0, row = 0, width = 0, height = 0;
};

template<size_t N>
struct Text {
    std::array<char, N> bytes{};
    size_t used = 0;

    void add(std::string_view value) {
        const size_t count = std::min(value.size(), N - 1 - used);
        std::copy_n(value.data(), count, bytes.data() + used);
        used += count;
    }
    std::string_view value() const { return {bytes.data(), used}; }
};

void formatTime(Text<192>& out, double seconds, bool wall, int zoneMinutes = 0) {
    char buffer[40]{};
    if (wall) {
        const int64_t minute = static_cast<int64_t>(std::floor(seconds / 60)) + zoneMinutes;
        const int clock = static_cast<int>((minute % 1440 + 1440) % 1440);
        std::snprintf(buffer, sizeof(buffer), "%02d:%02d", clock / 60, clock % 60);
    } else {
        const int64_t at = static_cast<int64_t>(std::clamp(seconds, 0., 1e10));
        const auto mins = static_cast<int>(at / 60);
        if (mins >= 60) std::snprintf(buffer, sizeof(buffer), "%d:%02d:%02d", mins / 60, mins % 60, static_cast<int>(at % 60));
        else std::snprintf(buffer, sizeof(buffer), "%d:%02d", mins, static_cast<int>(at % 60));
    }
    out.add(buffer);
}

} // namespace

struct ControlsEngine::State {
    explicit State(Part part) : part(part) {}
    Part part;
    Model model;
    Clock clock;
    Sheet sheet;
    bool valid = false, haveClock = false, enabled = true, focused = false, rtl = false, dirty = true;
    bool grabbed = false, dragging = false, centreDown = false, backDown = false;
    bool previewVisible = false, volumeHeld = false;
    float width = 0, height = 0, density = 1, volume = 0;
    int64_t ns = 0, generation = -1, focusSince = 0;
    int request = 0;
    std::optional<double> target, optimistic;
    int64_t optimisticSeek = -1, optimisticUntil = 0;
    std::optional<native::HeldKey> held;
    double heldOrigin = 0, heldDelta = 0, previewPosition = 0;
    std::optional<int64_t> previewAt, commitAt;
    std::vector<Event> events;

    bool interactive() const { return valid && enabled && !model.disabled; }
    double start() const { return model.live ? clock.liveStart : 0; }
    double end() const { return std::max(start(), model.live ? clock.liveEdge : clock.duration); }
    double bound(double value) const { return std::clamp(value, start(), end()); }
    double position() const {
        if (optimistic) return bound(*optimistic);
        const double elapsed = std::clamp((static_cast<double>(ns) - clock.anchor) / nsPerSecond, 0., 1.8);
        return bound(clock.position + (clock.moving ? elapsed * clock.speed : 0));
    }
    double shown() const { return target ? bound(*target) : position(); }
    bool canScrub() const { return interactive() && haveClock && end() > start(); }
    float endpoint(double at) const {
        const auto ratio = end() > start() ? (bound(at) - start()) / (end() - start()) : 0;
        return static_cast<float>((rtl ? 1 - ratio : ratio) * width);
    }
    float volumeX() const { return width * (rtl ? (1 - volume) : volume); }

    void emit(Event::Type type, std::optional<double> time = {}, Event::Phase phase = Event::Phase::End) {
        Event event{};
        event.type = type;
        event.session = model.session;
        event.source = model.source;
        event.id = model.id;
        event.seconds = time;
        event.phase = phase;
        event.focused = focused;
        event.request = request;
        event.value = volume;
        events.push_back(std::move(event));
    }

    void preview() {
        if (!target) return;
        ++request;
        previewVisible = true;
        previewPosition = shown();
        emit(Event::Type::Preview, previewPosition);
    }

    void cancel(bool tell = true) {
        if (previewVisible && tell) {
            ++request;
            emit(Event::Type::Preview);
        }
        previewVisible = false;
        grabbed = dragging = centreDown = backDown = false;
        target.reset();
        held.reset();
        previewAt.reset();
        commitAt.reset();
        sheet = {};
        dirty = true;
    }

    void aim(double at) {
        target = bound(at);
        dirty = true;
    }

    void commit() {
        const auto wanted = target ? std::optional<double>(shown()) : std::nullopt;
        if (wanted && std::abs(*wanted - position()) > 0.01) {
            optimistic = wanted;
            optimisticSeek = clock.seek;
            optimisticUntil = ns + seekGrace;
            emit(Event::Type::Commit, wanted);
        }
        cancel();
    }

    void settleGesture(int64_t at) {
        if (!model.live) previewAt = at + previewDelay;
        if (!grabbed) commitAt = at + releaseDelay;
    }

    void timelineHorizontal(Key key, bool down, int64_t at) {
        if (!canScrub()) return;
        if (down) {
            if (held && held->key == key) return;
            heldOrigin = shown();
            const auto sign = (key == Key::Right ? 1 : -1) * (rtl ? -1 : 1);
            heldDelta = sign * (sign < 0 ? model.back : model.forward);
            held = native::HeldKey{key, at, at};
            commitAt.reset();
            previewAt.reset();
            aim(heldOrigin);
            if (!previewVisible) preview();
        } else if (held && held->key == key) {
            const auto beforeRelease = *held;
            moveHeld(at);
            held.reset();
            if (beforeRelease.elapsed(at) < tapTime) aim(heldOrigin + heldDelta);
            settleGesture(at);
        }
    }

    void moveHeld(int64_t at) {
        if (!held || at <= held->frame) return;
        const double span = std::min(.05, (static_cast<double>(at) - held->frame) / nsPerSecond);
        held->frame = at;
        const double age = std::max(0., held->elapsed(at) / nsPerSecond);
        const double acceleration = std::min(12., 2.5 + age * 1.8);
        const double from = shown();
        const double next = bound(from + heldDelta * acceleration * span);
        if (next != from) aim(next);
    }

    void volumeKey(Key key, bool down) {
        if (down && !volumeHeld) {
            volumeHeld = true;
            emit(Event::Type::Volume, {}, Event::Phase::Begin);
            const bool up = (key == Key::Right) != rtl;
            volume = std::clamp(volume + (up ? 0.05f : -0.05f), 0.f, 1.f);
        } else if (!down && volumeHeld) {
            volumeHeld = false;
            emit(Event::Type::Volume, {}, Event::Phase::End);
        }
        dirty = true;
    }

    void activate() {
        if (!interactive()) return;
        if (part == Part::Button) {
            emit(Event::Type::Press);
        } else if (part == Part::Timeline && canScrub()) {
            if (target) commit();
            else {
                grabbed = true;
                aim(position());
                preview();
            }
        }
    }

    bool step(int64_t at) {
        const auto previous = shown();
        const auto oldNow = ns;
        ns = at;
        if (optimistic && at >= optimisticUntil) optimistic.reset();
        moveHeld(at);
        if (previewAt && at >= *previewAt) {
            previewAt.reset();
            preview();
        }
        if (commitAt && at >= *commitAt) commit();
        const bool passedTooltip = part == Part::Button && focused && model.tooltip &&
            oldNow - focusSince < tooltipDelay && at - focusSince >= tooltipDelay;
        return std::exchange(dirty, false) || (part == Part::Timeline && interactive() && haveClock && shown() != previous) ||
            passedTooltip;
    }

    void round(DrawSink& out, float x, float y, float w, float h, float r, RGBA colour, float stroke = 0) const {
        if (w <= 0 || h <= 0 || !(colour & 255)) return;
        if (r == 0 && stroke == 0) out.rect(x * density, y * density, w * density, h * density, colour);
        else out.roundRect(x * density, y * density, w * density, h * density,
                           std::clamp(r, 0.f, std::min(w, h) / 2) * density, colour, stroke * density);
    }

    void text(DrawSink& out, float x, float y, float span, TextAlign align,
              std::string_view label, RGBA colour) const {
        if (span <= 0 || label.empty()) return;
        out.text(x * density, y * density, span * density,
                 {model.fontSize * density, colour, model.font, align}, label);
    }

    void circle(DrawSink& out, float x, float y, float r, RGBA colour) const {
        round(out, x - r, y - r, 2 * r, 2 * r, r, colour);
    }

    void interval(DrawSink& out, double from, double to, float y, float h, RGBA colour) const {
        const auto left = endpoint(from), right = endpoint(to);
        round(out, std::min(left, right), y, std::abs(right - left), h, 0, colour);
    }

    bool filled() const { return model.filled || (focused && model.tv); }

    void drawTimeline(DrawSink& out) const {
        if (!haveClock || width <= 0 || end() <= start()) return;
        const float centre = model.trackHeight / 2;
        const float thickness = focused || target ? model.focusThickness : model.barThickness;
        const float top = centre - thickness / 2;
        const float head = endpoint(shown());
        round(out, 0, top, width, thickness, thickness / 2, model.track);
        interval(out, clock.bufferStart, clock.bufferEnd, top, thickness, model.strong);
        interval(out, start(), shown(), top, thickness, model.live || focused || target ? model.accent : model.ink);
        for (const auto& segment : model.segments) {
            if (segment.end > start() && segment.start < end()) {
                interval(out, segment.start, segment.end, top, thickness, segment.ink);
            }
        }
        for (auto it = std::lower_bound(model.chapters.begin(), model.chapters.end(), start());
             it != model.chapters.end() && *it <= end(); ++it) {
            round(out, endpoint(*it) - 1, top, 2, thickness, 0, model.page);
        }
        if (model.live) circle(out, endpoint(end()), centre, model.radius * .6f, model.liveInk);
        if (focused || target) circle(out, head, centre, model.radius + model.focusThickness, model.halo);
        circle(out, head, centre, model.radius, model.ink);

        Text<192> left, right;
        if (model.live) {
            left.add(model.livePrefix);
            formatTime(left, model.wallOffset + start(), true, clock.zoneMinutes);
            formatTime(right, model.wallOffset + end(), true, clock.zoneMinutes);
            if (!model.liveLabel.empty()) { right.add(" · "); right.add(model.liveLabel); }
        } else {
            formatTime(left, shown(), false);
            right.add("-");
            formatTime(right, end() - shown(), false);
        }
        const float leftWidth = width / 2;
        text(out, rtl ? leftWidth : 0, model.trackHeight, leftWidth, rtl ? TextAlign::Right : TextAlign::Left, left.value(), model.secondary);
        text(out, rtl ? 0 : leftWidth, model.trackHeight, leftWidth, rtl ? TextAlign::Left : TextAlign::Right, right.value(), model.secondary);
        if (!model.live && clock.wall > 0 && clock.speed > 0 && width >= 420) {
            Text<192> finish;
            const auto token = model.endsAt.find("{time}");
            if (token != std::string::npos) {
                finish.add(std::string_view(model.endsAt).substr(0, token));
                const double now = clock.wall + std::clamp((static_cast<double>(ns) - clock.anchor) / nsPerSecond, 0., 1.8);
                formatTime(finish, now + (end() - shown()) / clock.speed, true, clock.zoneMinutes);
                finish.add(std::string_view(model.endsAt).substr(token + 6));
                const float rightSpace = model.fontSize * (.65f * right.used + 1);
                const float span = std::max(0.f, width - 2 * rightSpace);
                text(out, rightSpace, model.trackHeight, span, rtl ? TextAlign::Left : TextAlign::Right, finish.value(), model.secondary);
            }
        }
        if (target) {
            Text<192> bubble;
            formatTime(bubble, shown() + (model.live ? model.wallOffset : 0), model.live, clock.zoneMinutes);
            const float bubbleWidth = std::min(width, std::max(44.f, model.fontSize * .64f * bubble.used + 12));
            const float bubbleX = std::clamp(head - bubbleWidth / 2, 0.f, width - bubbleWidth);
            const float bubbleY = centre - model.radius - 4 - model.labelHeight;
            round(out, bubbleX, bubbleY, bubbleWidth, model.labelHeight, 4, model.popover);
            text(out, bubbleX, bubbleY + std::max(0.f, (model.labelHeight - model.fontSize) / 2),
                 bubbleWidth, TextAlign::Center, bubble.value(), model.ink);
        }
    }

    void draw(DrawSink& out) const {
        if (!valid || !enabled || width <= 0 || height <= 0) return;
        if (part == Part::Timeline) {
            drawTimeline(out);
        } else if (part == Part::Button) {
            const float face = std::min(height, model.face);
            const float y = (height - face) / 2, x = width > height ? 0 : std::max(0.f, (width - face) / 2);
            const float w = width - 2 * x;
            if (filled()) round(out, x, y, w, face, model.radius, model.ink);
            else if (model.selected || centreDown) round(out, x, y, w, face, model.radius, model.hover);
            if (focused) {
                const float border = model.outlineOffset;
                round(out, x - border, y - border, w + 2 * border, face + 2 * border,
                      model.radius + border, model.accent, model.outlineWidth);
            }
        } else if (part == Part::Volume) {
            const float y = (height - model.barThickness) / 2;
            const float x = volumeX();
            round(out, 0, y, width, model.barThickness, model.barThickness / 2, model.track);
            round(out, rtl ? x : 0, y, rtl ? width - x : x, model.barThickness, model.barThickness / 2, model.ink);
            if (focused) circle(out, x, height / 2, model.knob / 2 + 3, model.halo);
            circle(out, x, height / 2, model.knob / 2, model.ink);
        }
    }
};

ControlsEngine::ControlsEngine(Part part) noexcept : state(new (std::nothrow) State(part)) {}
ControlsEngine::~ControlsEngine() = default;

void ControlsEngine::setModel(std::string_view json) noexcept {
    if (!state) return;
    try {
        auto& s = *state;
        const auto envelope = JsonReader(json).parse();
        if (envelope.kind != Json::Kind::Object) return;
        const auto& body = envelope.get("body");
        const auto version = serial(envelope, "generation");
        if (body.kind == Json::Kind::String && version <= s.generation) return;
        auto model = modelFrom(body.kind == Json::Kind::String ? JsonReader(body.string).parse() : envelope, s.part);
        if (model.session != s.model.session || model.source != s.model.source) {
            s.cancel();
            s.haveClock = false;
            s.optimistic.reset();
            s.clock = {};
        }
        if (s.part == Part::Volume && !s.dragging && !s.volumeHeld) s.volume = model.volume;
        s.model = std::move(model);
        s.generation = version;
        s.valid = s.dirty = true;
    } catch (...) {}
}

void ControlsEngine::setClock(std::string_view json, int64_t ns) noexcept {
    if (!state || state->part != Part::Timeline) return;
    try {
        auto& s = *state;
        const auto raw = JsonReader(json).parse();
        if (!s.valid || raw.get("session").string != s.model.session || serial(raw, "source") != s.model.source) return;
        if (raw.get("unavailable").flag()) {
            setSnapshotUnavailable(ns);
            return;
        }
        if (raw.get("position").kind != Json::Kind::Number) return;
        const auto seek = serial(raw, "seek");
        if (s.haveClock && seek < s.clock.seek) return;
        const auto at = seconds(raw, "position");
        if (s.optimistic && (seek > s.optimisticSeek || std::abs(at - *s.optimistic) < 1.5)) s.optimistic.reset();
        const bool liveRange = raw.get("liveStart").kind == Json::Kind::Number && raw.get("liveEdge").kind == Json::Kind::Number;
        s.clock = {seek, ns, at, std::max(0., seconds(raw, "duration")), seconds(raw, "bufferStart", at),
            seconds(raw, "bufferEnd", at), seconds(raw, "liveStart"), seconds(raw, "liveEdge"),
            std::clamp(seconds(raw, "speed", 1), 0., 16.), seconds(raw, "wallTime"),
            static_cast<int>(std::clamp(seconds(raw, "zoneMinutes"), -1440., 1440.)), raw.get("moving").flag()};
        s.ns = ns;
        s.haveClock = !s.model.live || liveRange;
        if (s.target) *s.target = s.bound(*s.target);
        s.dirty = true;
    } catch (...) {}
}

void ControlsEngine::setSnapshotUnavailable(int64_t ns) noexcept {
    if (!state) return;
    try {
        state->ns = ns;
        state->haveClock = false;
        state->optimistic.reset();
        state->cancel();
    } catch (...) {}
}

void ControlsEngine::setPreview(std::string_view json) noexcept {
    if (!state || state->part != Part::Timeline) return;
    try {
        auto& s = *state;
        if (json.empty()) { s.sheet = {}; s.dirty = true; return; }
        const auto raw = JsonReader(json).parse();
        if (!s.target || s.model.live || s.held || std::abs(s.shown() - s.previewPosition) > .5 ||
            raw.get("session").string != s.model.session ||
            serial(raw, "source") != s.model.source || serial(raw, "request") != s.request) return;
        const int columns = static_cast<int>(std::clamp<int64_t>(serial(raw, "columns"), 0, 64));
        const int rows = static_cast<int>(std::clamp<int64_t>(serial(raw, "rows"), 0, 64));
        const auto column = serial(raw, "column"), row = serial(raw, "row");
        const int width = static_cast<int>(positive(raw, "width")), height = static_cast<int>(positive(raw, "height"));
        const auto& uri = raw.get("uri").string;
        if (columns < 1 || rows < 1 || column < 0 || column >= columns || row < 0 || row >= rows ||
            width <= 0 || height <= 0 || uri.substr(0, 11) != "data:image/" || uri.size() > 2800000) return;
        s.sheet = {uri, "scrub/" + std::to_string(std::hash<std::string_view>{}(uri)), columns, rows,
                   static_cast<int>(column), static_cast<int>(row), width, height};
        s.dirty = true;
    } catch (...) {}
}

std::string_view ControlsEngine::spriteUri() const noexcept {
    return state ? std::string_view(state->sheet.uri) : std::string_view{};
}

std::optional<Sprite> ControlsEngine::sprite() const noexcept {
    if (!state) return {};
    const auto& s = *state;
    const auto& sheet = s.sheet;
    if (sheet.key.empty() || !s.target || s.held || !s.interactive() || !s.haveClock ||
        std::abs(s.shown() - s.previewPosition) > .5) return {};
    const float w = std::min({s.width, s.model.previewWidth, 260.f * sheet.width / sheet.height});
    const float h = w * sheet.height / sheet.width;
    const float x = std::clamp(s.endpoint(s.shown()) - w / 2, 0.f, s.width - w);
    const float y = s.model.trackHeight / 2 - s.model.radius - 4 - s.model.labelHeight - h;
    return Sprite{x * s.density, y * s.density, w * s.density, h * s.density,
                  static_cast<float>(sheet.column) / sheet.columns, static_cast<float>(sheet.row) / sheet.rows,
                  static_cast<float>(sheet.column + 1) / sheet.columns, static_cast<float>(sheet.row + 1) / sheet.rows, sheet.key};
}

void ControlsEngine::setSize(float w, float h, float density) noexcept {
    if (!state || !std::isfinite(w) || !std::isfinite(h) || !std::isfinite(density) || density <= 0) return;
    state->width = std::clamp(w / density, 0.f, 10000.f);
    state->height = std::clamp(h / density, 0.f, 10000.f);
    state->density = density;
    state->dirty = true;
}

void ControlsEngine::setEnabled(bool enabled, int64_t ns) noexcept {
    if (!state || state->enabled == enabled) return;
    try {
        state->enabled = enabled;
        state->ns = ns;
        if (!enabled) {
            if (state->volumeHeld || (state->part == Part::Volume && state->dragging)) {
                state->emit(Event::Type::Volume, {}, Event::Phase::Cancel);
                state->volumeHeld = false;
            }
            state->cancel();
        }
        state->dirty = true;
    } catch (...) {}
}

void ControlsEngine::setRtl(bool rtl) noexcept {
    if (state && state->rtl != rtl) { state->rtl = rtl; state->dirty = true; }
}

void ControlsEngine::focus(bool focused, int64_t ns) noexcept {
    if (!state || state->focused == focused) return;
    auto& s = *state;
    try {
        s.ns = ns;
        s.focused = focused;
        s.focusSince = ns;
        if (!focused) {
            if (s.grabbed) s.cancel();
            else if (s.target) s.commit();
            if (s.volumeHeld) {
                s.emit(Event::Type::Volume, {}, Event::Phase::End);
                s.volumeHeld = false;
            }
            s.centreDown = s.backDown = false;
        }
        s.emit(Event::Type::Focus);
        s.dirty = true;
    } catch (...) {}
}

bool ControlsEngine::key(Key key, bool down, int64_t ns) noexcept {
    if (!state || !state->interactive() || !state->focused) return false;
    auto& s = *state;
    if ((key == Key::Up || key == Key::Down || key == Key::Menu) ||
        (s.part == Part::Button && horizontal(key))) return false;
    try {
        if (key == Key::Back) {
            if (s.part != Part::Timeline || (!s.target && !s.backDown)) return false;
            if (down) s.backDown = true;
            else if (std::exchange(s.backDown, false)) {
                if (s.grabbed) s.cancel(); else s.commit();
            }
            return true;
        }
        s.ns = ns;
        if (horizontal(key)) {
            if (s.part == Part::Timeline) s.timelineHorizontal(key, down, ns);
            else if (s.part == Part::Volume) s.volumeKey(key, down);
            else return false;
            return true;
        }
        if (key == Key::Select && s.part != Part::Layer) {
            if (down) s.centreDown = true;
            else if (std::exchange(s.centreDown, false)) s.activate();
            s.dirty = true;
            return true;
        }
    } catch (...) {}
    return false;
}

bool ControlsEngine::pointer(double fraction, Event::Phase phase, int64_t ns) noexcept {
    if (!state || !state->interactive() || !std::isfinite(fraction)) return false;
    auto& s = *state;
    if (s.part != Part::Volume && (s.part != Part::Timeline || !s.canScrub())) return false;
    try {
        s.ns = ns;
        if (phase == Event::Phase::Begin) {
            s.dragging = true;
            s.held.reset();
            s.commitAt.reset();
        } else if (!s.dragging) return false;
        const auto ratio = std::clamp(s.rtl ? 1 - fraction : fraction, 0., 1.);
        if (s.part == Part::Volume) {
            if (phase != Event::Phase::Cancel) s.volume = static_cast<float>(ratio);
            if (phase != Event::Phase::Move) s.emit(Event::Type::Volume, {}, phase);
        } else if (phase == Event::Phase::Cancel) s.cancel();
        else {
            s.aim(s.start() + (s.end() - s.start()) * ratio);
            if (phase == Event::Phase::Begin) s.preview();
            else if (phase == Event::Phase::End) s.commit();
        }
        if (phase == Event::Phase::End || phase == Event::Phase::Cancel) s.dragging = false;
        s.dirty = true;
        return true;
    } catch (...) { return false; }
}

void ControlsEngine::activate(int64_t ns) noexcept {
    if (!state) return;
    try { state->ns = ns; state->activate(); } catch (...) {}
}

void ControlsEngine::accessibilityStep(int direction, int64_t ns) noexcept {
    if (!state || !state->interactive()) return;
    auto& s = *state;
    try {
        s.ns = ns;
        if (s.part == Part::Timeline && s.canScrub()) {
            s.aim(s.shown() + (direction < 0 ? -s.model.back : s.model.forward));
            s.commit();
        } else if (s.part == Part::Volume) {
            s.volume = std::clamp(s.volume + (direction < 0 ? -.1f : .1f), 0.f, 1.f);
            s.emit(Event::Type::Volume, {}, Event::Phase::End);
            s.dirty = true;
        }
    } catch (...) {}
}

bool ControlsEngine::advance(int64_t ns) noexcept {
    if (!state) return false;
    try { return state->step(ns); } catch (...) { return false; }
}

bool ControlsEngine::needsFrame(int64_t ns) const noexcept {
    if (!state || !state->interactive()) return false;
    const auto& s = *state;
    if (s.part == Part::Button) return s.focused && s.model.tooltip && ns - s.focusSince < tooltipDelay;
    return s.part == Part::Timeline && (s.held || s.previewAt || s.commitAt || s.optimistic ||
        (s.haveClock && s.clock.moving && static_cast<double>(ns) - s.clock.anchor < 1.8 * nsPerSecond));
}

void ControlsEngine::draw(DrawSink& sink) noexcept {
    if (state) try { state->draw(sink); } catch (...) {}
}

void ControlsEngine::drawTooltip(DrawSink& sink, float x, float y, float maxWidth) noexcept {
    if (!state || !wantsTooltip(state->ns)) return;
    try {
        const auto& s = *state;
        const float w = std::min(maxWidth, s.model.fontSize * .57f * s.model.label.size() + 18);
        const float h = s.model.fontSize * 1.6f;
        s.round(sink, x - w / 2, y - h, w, h, s.model.radius, s.model.popover);
        s.text(sink, x - w / 2 + 5, y - h + (h - s.model.fontSize) / 2, w - 10,
               TextAlign::Center, s.model.label, s.model.ink);
    } catch (...) {}
}

std::vector<Event> ControlsEngine::takeEvents() noexcept {
    return state ? std::exchange(state->events, {}) : std::vector<Event>{};
}

std::string_view ControlsEngine::accessibilityLabel() const noexcept {
    return state ? std::string_view(state->model.label) : std::string_view{};
}

bool ControlsEngine::filledFace() const noexcept { return state && state->filled(); }

bool ControlsEngine::previewing() const noexcept { return state && state->target.has_value(); }

bool ControlsEngine::wantsTooltip(int64_t ns) const noexcept {
    return state && state->part == Part::Button && state->interactive() && state->focused &&
        state->model.tv && state->model.tooltip && ns - state->focusSince >= tooltipDelay;
}

} // namespace vela::controls
