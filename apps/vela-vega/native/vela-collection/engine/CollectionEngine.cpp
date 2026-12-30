#include "CollectionEngine.h"
#include "CardPaint.h"
#include "ListPaint.h"

#include <new>

namespace vela::collection {
namespace {

using namespace detail;
using native::HeldKey;

constexpr int page = 24;
constexpr size_t maxReports = 12;
constexpr size_t maxImages = 48;
constexpr int64_t reportInterval = 90000000;
constexpr double tapNs = 145000000;
constexpr double longPressNs = 550000000;
constexpr float leadSeconds = 1.25f;

bool across(Key key) { return key == Key::Left || key == Key::Right; }
int direction(Key key) { return key == Key::Left || key == Key::Up ? -1 : 1; }

struct Card {
    std::string id, label;
    Scene rest, focused;
    Extent size{-1, -1};

    void prepare(Extent next, bool rtl, float fontScale) {
        size = next;
        if (!rest.nodes.empty()) layout(rest.nodes, 0, {0, 0, size.w, size.h}, rtl, fontScale);
        if (!focused.nodes.empty()) layout(focused.nodes, 0, {0, 0, size.w, size.h}, rtl, fontScale);
    }
};

Card cardFrom(const Json& raw) {
    Card card;
    card.id = raw.get("id").string;
    card.label = raw.get("label").string;
    card.rest = sceneFrom(raw.get("rest"));
    if (raw.get("focused").kind == Json::Kind::Array) card.focused = sceneFrom(raw.get("focused"));
    return card;
}

struct Span {
    int start = 0, end = 0;

    bool empty() const { return end <= start; }
    bool contains(int index) const { return index >= start && index < end; }
    bool operator==(const Span& other) const { return start == other.start && end == other.end; }
};

struct Lane {
    std::string id, heading;
    Lettering headingFont;
    RGBA headingFill = 0;
    Flow align = Flow::Start;
    int count = 0, columns = 1, remembered = 0;
    float cardWidth = 160, cardHeight = 240, gapX = 0, gapY = 0, leading = 0, trailing = 0;
    float headingHeight = 0, top = 0, height = 0, trackHeight = 0, padStart = 0, offset = 0;
    bool headingPress = false;
    std::vector<Extent> tracks;
    std::vector<float> prefix;
    std::unordered_map<int, Card> cards;
    std::optional<float> target;
    Span lastRange;

    float strideX() const { return cardWidth + gapX; }
    float strideY() const { return cardHeight + gapY; }
    int rowCount() const { return count > 0 ? (count - 1) / columns + 1 : 0; }
    Extent extent(int index) const { return index >= 0 && index < static_cast<int>(tracks.size()) ? tracks[index] : Extent{cardWidth, cardHeight}; }

    float before(int index) const {
        const int tracked = static_cast<int>(tracks.size());
        if (index <= tracked && !prefix.empty()) return prefix[index];
        return (prefix.empty() ? 0 : prefix.back()) + (index - tracked) * strideX();
    }

    float contentWidth(bool shelf) const {
        const int cells = shelf ? count : std::min(columns, count);
        return leading + trailing + std::max(0.f, (shelf ? before(cells) : cells * strideX()) - gapX);
    }

    float maximumX(bool shelf, float width) const { return std::max(0.f, contentWidth(shelf) - width); }

    float center(int index, bool shelf) const {
        return padStart + (shelf ? before(index) : index % columns * strideX()) + extent(index).w / 2;
    }

    int shelfAt(float at) const {
        at -= padStart;
        if (!prefix.empty() && at < prefix.back()) {
            const auto found = std::upper_bound(prefix.begin(), prefix.end(), at);
            return found == prefix.begin() ? 0 : static_cast<int>(found - prefix.begin() - 1);
        }
        const auto behind = static_cast<int>(tracks.size());
        return std::clamp(behind + static_cast<int>(std::floor((at - (prefix.empty() ? 0 : prefix.back())) / strideX())),
                          0, std::max(0, count - 1));
    }

    const Card* at(int index) const {
        const auto it = cards.find(index);
        return it != cards.end() ? &it->second : nullptr;
    }
};

Lane laneFrom(const Json& raw) {
    Lane lane;
    lane.id = raw.get("id").string;
    lane.count = std::max(0, integer(raw, "total"));
    lane.columns = std::clamp(integer(raw, "columns", 1), 1, 4096);
    lane.cardWidth = std::max(1.f, number(raw, "cardWidth", lane.cardWidth));
    lane.cardHeight = std::max(1.f, number(raw, "cardHeight", lane.cardHeight));
    lane.gapX = nonnegative(raw, "columnGap");
    lane.gapY = nonnegative(raw, "rowGap");
    lane.leading = nonnegative(raw, "leading"); lane.trailing = nonnegative(raw, "trailing");
    lane.align = flow(raw.get("align").string);
    const auto& heading = raw.get("heading");
    lane.heading = heading.get("text").string;
    lane.headingHeight = nonnegative(heading, "height");
    lane.headingPress = heading.get("pressable").flag();
    lane.headingFont = lettering(heading.get("style"));
    lane.headingFill = colour(heading.get("style").get("backgroundColor"), 0);
    const auto& tracks = raw.get("tracks").array;
    const size_t trackCount = std::min(tracks.size(), static_cast<size_t>(lane.count));
    lane.trackHeight = trackCount == static_cast<size_t>(lane.count) && trackCount > 0 ? 0 : lane.cardHeight;
    if (trackCount) lane.prefix.push_back(0);
    for (size_t i = 0; i < trackCount; ++i) {
        const Extent extent{std::max(1.f, number(tracks[i], "width", lane.cardWidth)),
                            std::max(1.f, number(tracks[i], "height", lane.cardHeight))};
        lane.tracks.push_back(extent);
        lane.prefix.push_back(lane.prefix.back() + extent.w + lane.gapX);
        lane.trackHeight = std::max(lane.trackHeight, extent.h);
    }
    return lane;
}

struct Position {
    size_t lane = 0;
    int index = 0; // -1 means a pressable shelf heading.
    bool operator==(const Position& other) const { return lane == other.lane && index == other.index; }
    bool operator!=(const Position& other) const { return !(*this == other); }
};

struct Glide {
    HeldKey held;
    Position initial;
    float point;
};

struct RangeNote { size_t lane; Span span; };

struct ScrollNote {
    float offset = 0, content = 0, viewport = 0;
    int index = 0, last = 0;
};

struct Command {
    int64_t generation, serial;
    std::string lane;
    std::optional<int> index;
    std::optional<float> offset;
    bool animated;
};

float settle(float value, float target, double seconds) {
    const float next = value + (target - value) * static_cast<float>(1 - std::exp(-seconds * 24));
    return std::abs(target - next) < .05f ? target : next;
}

} // namespace

struct CollectionEngine::State {
    std::vector<Lane> lanes;
    std::vector<ListRow> baseRows;
    std::unordered_map<int, ListRow> updates;
    std::unordered_map<std::string, int> rowIds;
    std::vector<int> selectable;
    ReadyImages ready, unavailable;
    ListLook look;
    std::vector<Event> actions;
    std::array<RangeNote, maxReports> pendingRanges{};
    size_t rangeCount = 0;
    std::optional<ScrollNote> pendingScroll, lastScroll;
    std::optional<Command> command;
    std::string pendingPatches, pendingUpdates;
    std::string chosen, initialFocus;
    std::optional<Glide> glide;
    std::optional<int64_t> pressed;
    std::optional<Key> edgeDown;
    Position cursor{};
    std::optional<float> targetY;
    int64_t generation = -1, applied = -1, commandSerial = -1, updateSerial = -1, toTop = -1;
    int64_t lastFrame = 0, lastReport = -reportInterval;
    float width = 0, height = 0, density = 1, header = 0, topInset = 0, bottomInset = 0, content = 0;
    float y = 0, fontScale = 1;
    float listTop = 0, listBottom = 0, listFontScale = 1;
    bool listRtl = false, listStill = false, listActive = true;
    int listColumns = 1;
    RGBA placeholder = 0x252830ff;
    float placeholderRadius = 8;
    bool list = false, shelves = false, horizontal = false, pager = false, rtl = false, focused = false;
    bool active = true, trap = false, dismissible = false, hasRowMenu = false, observeFocus = false, observeWindow = false;
    bool still = false, dirty = true, report = true, focusPending = false, longFired = false, menuDown = false, backDown = false;

    bool measured() const { return width > 0 && height > 0; }
    float maximumY() const { return std::max(0.f, content - height); }
    int rowCount() const { return static_cast<int>(baseRows.size()); }
    float listHeight() const { return look.height + std::max(0.f, fontScale - 1) * 28; }
    float vx() const { return std::max(480.f, width * 1.25f); }
    float vy() const { return std::max(380.f, height * 1.35f); }
    bool hasCursor() const {
        if (list) return cursor.index >= 0 && cursor.index < rowCount() && rowAt(cursor.index).selectable();
        return cursor.lane < lanes.size() && (cursor.index >= 0 ? cursor.index < lanes[cursor.lane].count : lanes[cursor.lane].headingPress);
    }

    const ListRow& rowAt(int index) const {
        const auto it = updates.find(index);
        return it != updates.end() ? it->second : baseRows[index];
    }

    size_t laneIndex(std::string_view id) const {
        const auto it = std::find_if(lanes.begin(), lanes.end(), [&](const Lane& lane) { return lane.id == id; });
        return static_cast<size_t>(it - lanes.begin());
    }

    size_t laneAt(float position) const {
        const auto it = std::lower_bound(lanes.begin(), lanes.end(), position,
            [](const Lane& lane, float p) { return lane.top + lane.height <= p; });
        return static_cast<size_t>(it - lanes.begin());
    }

    int lookup(std::string_view id) const {
        if (id.empty()) return -1;
        const auto it = rowIds.find(std::string(id));
        return it == rowIds.end() ? -1 : it->second;
    }

    void indexList() {
        rowIds.clear();
        rowIds.reserve(baseRows.size());
        selectable.clear();
        for (int i = 0; i < rowCount(); ++i) {
            const auto& row = rowAt(i);
            rowIds.try_emplace(row.id, i);
            if (row.selectable()) selectable.push_back(i);
        }
    }

    int initialRow() const {
        for (const auto& id : {std::string_view(initialFocus), std::string_view(chosen)}) {
            const auto i = lookup(id);
            if (i >= 0 && rowAt(i).selectable()) return i;
        }
        return selectable.empty() ? -1 : selectable.front();
    }

    void stop() {
        glide.reset(); pressed.reset(); edgeDown.reset();
        longFired = false; menuDown = false; backDown = false;
    }

    void updateGeometry(bool prepare = false) {
        float top = topInset + (horizontal || list ? 0 : header);
        if (list) {
            top += (rowCount() > 0 ? (rowCount() - 1) / listColumns + 1 : 0) * listHeight();
        } else {
            for (auto& lane : lanes) {
                lane.top = top;
                const float cardBand = shelves ? (lane.count ? lane.trackHeight : 0)
                    : std::max(0.f, lane.rowCount() * lane.strideY() - lane.gapY);
                lane.height = lane.headingHeight + cardBand + (shelves && !horizontal ? lane.gapY : 0);
                if (!horizontal) top += lane.height;
                else top = std::max(top, topInset + lane.height);
                lane.padStart = lane.leading;
                lane.offset = std::clamp(lane.offset, 0.f, lane.maximumX(shelves, width));
                if (lane.target) *lane.target = std::clamp(*lane.target, 0.f, lane.maximumX(shelves, width));
                if (prepare) {
                    for (auto& [index, card] : lane.cards) card.prepare(lane.extent(index), rtl, fontScale);
                }
            }
        }
        content = std::max(0.f, top + bottomInset);
        y = std::clamp(y, 0.f, maximumY());
        if (targetY) *targetY = std::clamp(*targetY, 0.f, maximumY());
        dirty = report = true;
    }

    Box itemBox(Position pos) const {
        if (list) {
            const float w = width / listColumns;
            const float x = pos.index % listColumns * w;
            return {rtl ? width - x - w : x, topInset + pos.index / listColumns * listHeight() - y, w, listHeight()};
        }
        const auto& lane = lanes[pos.lane];
        const float top = lane.top - y;
        if (pos.index < 0) return {0, top, width, lane.headingHeight};
        const auto size = lane.extent(pos.index);
        const float x = lane.padStart + (shelves ? lane.before(pos.index) : pos.index % lane.columns * lane.strideX()) - lane.offset;
        const float room = std::max(0.f, lane.trackHeight - size.h);
        const float inset = lane.align == Flow::Center ? room / 2 : lane.align == Flow::End ? room : 0;
        return {rtl ? width - x - size.w : x,
                top + lane.headingHeight + (shelves ? inset : pos.index / lane.columns * lane.strideY()), size.w, size.h};
    }

    Span listVisible(float from, float to) const {
        const int a = std::max(0, static_cast<int>(std::floor((from - topInset) / listHeight())));
        const int b = std::max(0, static_cast<int>(std::ceil((to - topInset) / listHeight())));
        return {std::min(rowCount(), a * listColumns), std::min(rowCount(), b * listColumns)};
    }

    Span visible(size_t i, float from, float to, float xFrom, float xTo) const {
        const auto& lane = lanes[i];
        if (!lane.count || to <= lane.top + lane.headingHeight || from >= lane.top + lane.height) return {};
        if (shelves) {
            if (xTo <= lane.padStart || xFrom >= lane.padStart + lane.before(lane.count)) return {};
            const int start = lane.shelfAt(xFrom);
            const int last = lane.shelfAt(std::nextafter(xTo, -std::numeric_limits<float>::infinity()));
            return {start, std::min(lane.count, last + 1)};
        }
        const auto body = lane.top + lane.headingHeight;
        const int first = std::max(0, static_cast<int>(std::floor((from - body) / lane.strideY())));
        const int last = std::max(0, static_cast<int>(std::ceil((to - body) / lane.strideY())));
        return {std::min(lane.count, first * lane.columns), std::min(lane.count, last * lane.columns)};
    }

    float centerY(Position p) const {
        const auto b = itemBox(p);
        return b.y + y + b.h / 2;
    }

    float centerX(Position p) const {
        if (list) return (p.index % listColumns + .5f) * (width / listColumns);
        return p.index < 0 ? lanes[p.lane].padStart : lanes[p.lane].center(p.index, shelves);
    }

    void select(Position p) {
        if (p == cursor) return;
        cursor = p;
        if (!list && p.index >= 0) lanes[p.lane].remembered = p.index;
        focusPending = dirty = true;
    }

    Position first() const {
        if (list) return {0, initialRow()};
        for (size_t i = 0; i < lanes.size(); ++i) {
            if (lanes[i].count) return {i, 0};
            if (lanes[i].headingPress) return {i, -1};
        }
        return {lanes.size(), 0};
    }

    std::optional<Position> destination(Position p, Key key) const {
        const int step = direction(key) * (across(key) && rtl ? -1 : 1);
        if (list) {
            const int col = p.index % listColumns;
            const int row = p.index / listColumns;
            if (across(key)) {
                for (int at = p.index + step; at >= 0 && at < rowCount() && at / listColumns == row; at += step) {
                    if (rowAt(at).selectable()) return Position{0, at};
                }
            } else if (listColumns == 1) {
                if (step > 0) {
                    const auto next = std::upper_bound(selectable.begin(), selectable.end(), p.index);
                    if (next != selectable.end()) return Position{0, *next};
                } else {
                    const auto next = std::lower_bound(selectable.begin(), selectable.end(), p.index);
                    if (next != selectable.begin()) return Position{0, *std::prev(next)};
                }
            } else {
                auto at = static_cast<int>(row + step) * listColumns + col;
                while (at >= 0 && at < rowCount()) {
                    if (rowAt(at).selectable()) return Position{0, at};
                    at += step * listColumns;
                }
            }
            return {};
        }
        const auto& lane = lanes[p.lane];
        if (across(key)) {
            const int to = p.index + step;
            if (to >= 0 && to < lane.count && (shelves || to / lane.columns == p.index / lane.columns)) return Position{p.lane, to};
            if (to < 0 && !horizontal && lane.headingPress && p.index == 0 && shelves) return Position{p.lane, -1};
            return {};
        }
        if (horizontal) return {};
        if (!shelves && p.index >= 0) {
            const int row = p.index / lane.columns + step;
            if (row >= 0 && row < lane.rowCount()) return Position{p.lane, std::min(lane.count - 1, row * lane.columns + p.index % lane.columns)};
        }
        if (step > 0 && p.index < 0 && lane.count) return Position{p.lane, lane.remembered};
        if (step < 0 && p.index >= 0 && lane.headingPress) return Position{p.lane, -1};
        for (int i = static_cast<int>(p.lane) + step; i >= 0 && i < static_cast<int>(lanes.size()); i += step) {
            const auto& next = lanes[i];
            if (next.count) return Position{static_cast<size_t>(i), shelves ? next.remembered : step > 0 ? 0 : next.count - 1};
            if (next.headingPress) return Position{static_cast<size_t>(i), -1};
        }
        return {};
    }

    void reveal(Position p, bool animated = true) {
        if (!hasCursor() || !measured()) return;
        const auto b = itemBox(p);
        const auto fit = [](float offset, float start, float size, float port, float maximum) {
            if (size > port || start < 0) offset += start;
            else if (start + size > port) offset += start + size - port;
            return std::clamp(offset, 0.f, maximum);
        };
        if (!horizontal) {
            const float next = fit(y, b.y, b.h, height, maximumY());
            if (animated && !still && y != next) targetY = next;
            else { targetY.reset(); y = next; }
        }
        if (!list && p.index >= 0) {
            auto& lane = lanes[p.lane];
            const float next = fit(lane.offset, rtl ? width - b.x - b.w : b.x, b.w, width, lane.maximumX(shelves, width));
            if (animated && !still && lane.offset != next) lane.target = next;
            else { lane.target.reset(); lane.offset = next; }
        }
        dirty = report = true;
    }

    void applyCommand() {
        if (!command || list || !measured() || command->generation != generation) return;
        if (!command->lane.empty() && laneIndex(command->lane) == lanes.size()) return;
        const auto next = std::move(*command);
        command.reset();
        if (next.serial <= commandSerial) return;
        commandSerial = next.serial;
        stop();
        const auto lane = next.lane.empty() ? cursor.lane : laneIndex(next.lane);
        if (lane < lanes.size() && next.index && lanes[lane].count) {
            select({lane, std::clamp(*next.index, 0, lanes[lane].count - 1)});
            focusPending = true;
            reveal(cursor, next.animated);
        } else if (!next.offset && next.lane.empty()) {
            select(first());
            if (next.animated && !still) targetY = 0;
            else { targetY.reset(); y = 0; }
        }
        if (next.offset && lane < lanes.size()) {
            auto& track = lanes[lane];
            const float offset = std::clamp(*next.offset, 0.f, track.maximumX(shelves, width));
            if (next.animated && !still) track.target = offset;
            else { track.target.reset(); track.offset = offset; }
        }
        dirty = report = true;
    }

    Position atVertical(float point, int step) const {
        if (list) {
            const int row = std::clamp(static_cast<int>((point - topInset) / listHeight()), 0, std::max(0, (rowCount() - 1) / listColumns));
            const int ideal = std::min(rowCount() - 1, row * listColumns + cursor.index % listColumns);
            if (ideal >= 0 && rowAt(ideal).selectable()) return {0, ideal};
            const auto next = std::lower_bound(selectable.begin(), selectable.end(), ideal);
            if (step > 0 && next != selectable.begin()) return {0, *std::prev(next)};
            if (step < 0 && next != selectable.end()) return {0, *next};
            return cursor;
        }
        const auto i = std::min(laneAt(point), lanes.size() - 1);
        const auto& lane = lanes[i];
        if (point < lane.top + lane.headingHeight && lane.headingPress) return {i, -1};
        if (!lane.count) return cursor;
        if (shelves) return {i, lane.remembered};
        const int row = std::clamp(static_cast<int>((point - lane.top - lane.headingHeight) / lane.strideY()), 0, lane.rowCount() - 1);
        const int column = std::max(cursor.index, 0) % lanes[cursor.lane].columns;
        return {i, std::min(lane.count - 1, row * lane.columns + std::min(column, lane.columns - 1))};
    }

    bool sceneReady(const std::vector<Node>& nodes, unsigned depth = 0) const {
        if (depth >= 64) return true;
        for (const auto& node : nodes) {
            if (node.kind != Kind::Image || node.art.key.empty() || ready.find(node.art.key) != ready.end()) continue;
            if (unavailable.find(node.art.key) == unavailable.end() || !sceneReady(node.fallback, depth + 1)) return false;
        }
        return true;
    }

    bool shelfReady(size_t index) const {
        const auto& lane = lanes[index];
        const auto span = visible(index, lane.top, lane.top + lane.height, lane.offset, lane.offset + width);
        for (int i = span.start; i < span.end; ++i) {
            const auto* card = lane.at(i);
            if (!card || !sceneReady(card->rest.nodes) || !sceneReady(card->focused.nodes)) return false;
        }
        return true;
    }

    float shelfGlideOffset(float next, int step) const {
        if (!shelves || horizontal || lanes.empty() || next == y) return next;
        const auto first = std::min(laneAt(step > 0 ? y + height : y), lanes.size() - 1);
        const auto last = std::min(laneAt(step > 0 ? next + height : next), lanes.size() - 1);
        for (size_t i = first;; i = step > 0 ? i + 1 : i - 1) {
            const auto& lane = lanes[i];
            const auto edge = step > 0 ? lane.top + lane.headingHeight - height : lane.top + lane.height;
            // Recheck the leading shelf while stopped so the held key can
            // continue as soon as its artwork arrives.
            if ((step > 0 ? next > edge : next < edge) && !shelfReady(i)) {
                return step > 0 ? std::clamp(edge, y, next) : std::clamp(edge, next, y);
            }
            if (i == last) return next;
        }
    }

    void advanceGlide(int64_t ns) {
        if (!glide || ns <= glide->held.frame || !hasCursor()) return;
        const Key key = glide->held.key;
        const float seconds = static_cast<float>(std::clamp((static_cast<double>(ns) - glide->held.frame) / 1e9, 0.0, .05));
        glide->held.frame = ns;
        const int step = direction(key) * (across(key) && rtl ? -1 : 1);
        if (across(key)) {
            if (list) {
                const float stride = width / listColumns;
                const int first = glide->initial.index / listColumns * listColumns;
                const int last = std::min(rowCount() - 1, first + listColumns - 1);
                glide->point = std::clamp(glide->point + step * vx() * seconds, stride / 2, centerX({0, last}));
                const int next = std::clamp(first + static_cast<int>(glide->point / stride), first, last);
                if (rowAt(next).selectable()) select({0, next});
                return;
            }
            auto& lane = lanes[cursor.lane];
            if (cursor.index < 0) {
                if (step > 0 && lane.count) select({cursor.lane, 0});
                return;
            }
            const int first = shelves ? 0 : glide->initial.index / lane.columns * lane.columns;
            const int last = shelves ? lane.count - 1 : std::min(lane.count - 1, first + lane.columns - 1);
            const float before = glide->point;
            glide->point = std::clamp(before + step * vx() * seconds, lane.center(first, shelves), lane.center(last, shelves));
            const float next = std::clamp(lane.offset + glide->point - before, 0.f, lane.maximumX(shelves, width));
            dirty |= lane.offset != next;
            lane.offset = next;
            const int index = shelves ? lane.shelfAt(glide->point)
                : first + static_cast<int>(std::floor((glide->point - lane.padStart) / lane.strideX()));
            select({cursor.lane, std::clamp(index, first, last)});
        } else {
            const float before = glide->point;
            glide->point = std::clamp(before + step * vy() * seconds, 0.f, content);
            const float wanted = std::clamp(y + glide->point - before, 0.f, maximumY());
            const float next = shelfGlideOffset(wanted, step);
            glide->point += next - wanted;
            dirty |= y != next;
            y = next;
            select(atVertical(glide->point, step));
        }
    }

    void announce(Event::Type type, Key key = Key::Up, std::string_view action = {}) {
        Event event{};
        event.type = type;
        event.generation = generation;
        event.direction = key;
        event.action = action;
        if (hasCursor()) {
            event.index = cursor.index;
            const auto b = itemBox(cursor);
            event.left = b.x; event.top = b.y; event.right = b.x + b.w; event.bottom = b.y + b.h;
            event.width = b.w; event.height = b.h;
            event.hasRect = true;
            if (list) event.id = rowAt(cursor.index).id;
            else {
                const auto& lane = lanes[cursor.lane];
                event.lane = lane.id;
                if (const auto* card = lane.at(cursor.index)) event.id = card->id;
                else if (cursor.index >= 0 && type != Event::Type::ReachEdge && type != Event::Type::ItemBlur) return;
            }
        }
        actions.push_back(std::move(event));
    }

    void press(bool longPress) {
        if (!hasCursor()) return;
        if (list) {
            const auto& row = rowAt(cursor.index);
            if (longPress && hasRowMenu) announce(Event::Type::RowMenu);
            else if (longPress && !row.favourite.empty()) announce(Event::Type::RowAction, Key::Menu, "favorite");
            else if (longPress && !row.album.empty()) announce(Event::Type::RowAction, Key::Menu, "album");
            else if (!longPress) announce(Event::Type::Pick);
        } else if (cursor.index < 0) {
            if (!longPress) announce(Event::Type::LanePress);
        } else {
            announce(longPress ? Event::Type::ItemLongPress : Event::Type::ItemPress);
        }
    }

    void focusEvent() {
        if (!focusPending || !focused || !hasCursor() || glide) return;
        if (list) {
            if (observeFocus) announce(Event::Type::RowFocus);
        } else if (cursor.index >= 0) {
            if (!lanes[cursor.lane].at(cursor.index)) return;
            announce(Event::Type::ItemFocus);
        }
        focusPending = false;
    }

    void window(int64_t ns) {
        if (!measured() || (!dirty && !report) ||
            (!report && static_cast<double>(ns) - lastReport < reportInterval)) return;
        lastReport = ns;
        report = false;
        if (list) {
            if (!observeWindow) return;
            const auto span = listVisible(y, y + height);
            if (span.empty()) return;
            queueScroll({y, 0, height, span.start, span.end - 1});
            return;
        }
        const float dy = glide && !across(glide->held.key) ? direction(glide->held.key) * vy() * leadSeconds
            : !glide && shelves && !horizontal ? vy() * leadSeconds : 0;
        const float aheadTop = std::max(0.f, y + std::min(0.f, dy));
        const float aheadBottom = y + height + std::max(0.f, dy);
        const auto first = horizontal ? 0 : laneAt(y);
        const auto start = horizontal ? 0 : laneAt(aheadTop);
        std::array<size_t, maxReports> order{};
        size_t count = 0;
        for (size_t i = first; i < lanes.size() && (horizontal || lanes[i].top < y + height) && count < order.size(); ++i) {
            order[count++] = i;
            if (horizontal) break;
        }
        if (!horizontal && dy != 0) {
            if (dy < 0) {
                for (size_t i = first; i > start && count < order.size();) order[count++] = --i;
            } else {
                for (size_t i = first + count; i < lanes.size() && lanes[i].top < aheadBottom && count < order.size(); ++i) order[count++] = i;
            }
        }
        for (size_t j = 0; j < count; ++j) {
            const auto i = order[j];
            auto& lane = lanes[i];
            const float dx = glide && across(glide->held.key) && cursor.lane == i
                ? direction(glide->held.key) * (rtl ? -1 : 1) * vx() * leadSeconds : 0;
            const auto shown = visible(i, y, y + height, lane.offset, lane.offset + width);
            const auto projected = visible(i, aheadTop, aheadBottom, std::max(0.f, lane.offset + std::min(dx, 0.f)),
                                           lane.offset + width + std::max(0.f, dx));
            if (projected.empty()) continue;
            const int centreStart = shown.empty() ? projected.start : shown.start;
            const int centreEnd = shown.empty() ? projected.end : shown.end;
            const int start = std::max({0, projected.start - 12, centreStart - 4 * page});
            const int end = std::min({lane.count, projected.end + 12, centreEnd + 4 * page});
            const Span request{start / page * page, std::min(lane.count, (end + page - 1) / page * page)};
            if (request.empty() || request == lane.lastRange) continue;
            for (size_t at = 0; at < rangeCount; ++at) {
                if (pendingRanges[at].lane == i) {
                    pendingRanges[at].span = request;
                    lane.lastRange = request;
                    break;
                }
            }
            if (lane.lastRange == request) continue;
            if (rangeCount == pendingRanges.size()) break;
            pendingRanges[rangeCount++] = {i, request};
            lane.lastRange = request;
        }
        if (horizontal && pager && !lanes.empty()) {
            const auto& lane = lanes.front();
            queueScroll({lane.offset, lane.contentWidth(shelves), width, lane.shelfAt(lane.offset), 0});
        } else if (!horizontal && !lanes.empty()) {
            const int index = shelves ? static_cast<int>(std::min(first, lanes.size() - 1))
                : visible(0, y, y + height, 0, width).start;
            queueScroll({y, 0, height, index, 0});
        }
    }

    void queueScroll(ScrollNote value) {
        if (lastScroll && lastScroll->offset == value.offset && lastScroll->index == value.index &&
            lastScroll->last == value.last && lastScroll->content == value.content && lastScroll->viewport == value.viewport) return;
        pendingScroll = lastScroll = value;
    }

    bool step(int64_t ns) {
        if (!active || !measured()) return std::exchange(dirty, false);
        const double seconds = std::clamp((static_cast<double>(ns) - lastFrame) / 1e9, 0.0, .05);
        lastFrame = ns;
        if (glide) advanceGlide(ns);
        if (targetY) {
            const float before = y;
            y = settle(y, *targetY, seconds);
            if (y == *targetY) targetY.reset();
            dirty |= y != before;
        }
        const auto first = horizontal ? 0 : laneAt(y);
        for (size_t i = first; i < lanes.size() && lanes[i].top < y + height; ++i) {
            auto& lane = lanes[i];
            if (!lane.target) continue;
            const float before = lane.offset;
            lane.offset = settle(lane.offset, *lane.target, seconds);
            if (lane.offset == *lane.target) lane.target.reset();
            dirty |= lane.offset != before;
        }
        if (pressed && !longFired && static_cast<double>(ns) - *pressed >= longPressNs && (!list || hasRowMenu)) {
            longFired = true;
            press(true);
        }
        focusEvent();
        window(ns);
        return std::exchange(dirty, false);
    }

    template<class Visit>
    void visitVisible(Visit&& visit) const {
        if (list) {
            const auto span = listVisible(y, y + height);
            for (int i = span.start; i < span.end; ++i) visit(Position{0, i});
            return;
        }
        const auto first = horizontal ? 0 : laneAt(y);
        for (size_t i = first; i < lanes.size() && lanes[i].top < y + height; ++i) {
            const auto& lane = lanes[i];
            const auto span = visible(i, y, y + height, lane.offset, lane.offset + width);
            if (lane.headingHeight > 0 && lane.top + lane.headingHeight > y) visit(Position{i, -1});
            if (shelves) {
                for (int index = span.start; index < span.end; ++index) visit(Position{i, index});
            } else if (!span.empty()) {
                const int colStart = std::clamp(static_cast<int>(std::floor((lane.offset - lane.padStart) / lane.strideX())), 0, lane.columns);
                const int colEnd = std::clamp(static_cast<int>(std::ceil((lane.offset + width - lane.padStart) / lane.strideX())), 0, lane.columns);
                for (int base = span.start; base < span.end; base += lane.columns) {
                    for (int at = base + colStart; at < std::min(span.end, base + colEnd); ++at) visit(Position{i, at});
                }
            }
            if (horizontal) break;
        }
    }

    void paintItem(const Canvas& canvas, Position pos) const {
        const Box box = itemBox(pos);
        const bool selected = focused && pos == cursor;
        if (list) {
            const auto& row = rowAt(pos.index);
            paintList(canvas, look, row, box, selected, row.checked || row.id == chosen, rtl, fontScale);
            return;
        }
        const auto& lane = lanes[pos.lane];
        if (pos.index < 0) {
            canvas.round(box, 0, lane.headingFill);
            const auto& h = lane.headingFont;
            canvas.text(box.inset(lane.leading, std::max(0.f, (box.h - h.size) / 2), lane.trailing, 0),
                        {h.size * fontScale, h.ink, h.font, h.align, h.weight}, lane.heading, h.lines);
            if (selected) canvas.round(box, 6, 0xffffffff, 2);
            return;
        }
        const auto* card = lane.at(pos.index);
        const Scene* scene = card ? &(selected && card->focused.nodes.size() > 1 ? card->focused : card->rest) : nullptr;
        if (!scene || scene->nodes.size() <= 1) {
            canvas.round(box, placeholderRadius, placeholder);
            if (selected) canvas.round(box, placeholderRadius, 0xffffffff, 2);
            return;
        }
        paint(canvas, scene->nodes, 0, box, fontScale);
        if (selected && !scene->authoredFocus && scene == &card->rest) canvas.round(box, placeholderRadius, 0xffffffff, 2);
    }

    void draw(DrawSink& sink, PaintExtras* extras) const {
        if (!measured() || !active) return;
        const Canvas canvas{sink, ready, density, placeholder, extras};
        canvas.clip({0, 0, width, height});
        visitVisible([&](Position pos) {
            if (!focused || pos != cursor) paintItem(canvas, pos);
        });
        if (focused && hasCursor()) {
            const auto b = itemBox(cursor);
            if (b.x + b.w > 0 && b.x < width && b.y + b.h > 0 && b.y < height) paintItem(canvas, cursor);
        }
        sink.popClip();
    }

    size_t images(ImageRequest* out, size_t capacity) const {
        if (!active || !measured() || out == nullptr) return 0;
        capacity = std::min(capacity, maxImages);
        size_t count = 0;
        const auto add = [&](const Art& art) {
            if (art.key.empty() || count >= capacity) return;
            for (size_t j = 0; j < count; ++j) if (out[j].key == art.key) return;
            out[count++] = {art.key, art.uri, art.fit, &art.headers};
        };
        const auto addScene = [&](auto&& visit, const std::vector<Node>& nodes, unsigned depth) -> void {
            if (depth >= 64) return;
            for (const auto& node : nodes) {
                if (count >= capacity) break;
                if (node.kind != Kind::Image) continue;
                add(node.art);
                if (!node.fallback.empty() && ready.find(node.art.key) == ready.end()) visit(visit, node.fallback, depth + 1);
            }
        };
        const auto addAt = [&](Position pos) {
            if (pos.index < 0 || count >= capacity) return;
            if (list) {
                if (look.imageWidth > 0) add(rowAt(pos.index).art);
            } else if (const auto* card = lanes[pos.lane].at(pos.index)) {
                if (shelves && !horizontal) {
                    addScene(addScene, card->rest.nodes, 0);
                    addScene(addScene, card->focused.nodes, 0);
                } else {
                    const bool chosen = focused && cursor == pos && !card->focused.nodes.empty();
                    addScene(addScene, chosen ? card->focused.nodes : card->rest.nodes, 0);
                }
            }
        };
        visitVisible(addAt);
        const int step = glide ? direction(glide->held.key) : 1;
        if (list) {
            const auto show = listVisible(y, y + height);
            for (int i = step > 0 ? show.end : show.start - 1, left = page;
                 i >= 0 && i < rowCount() && left > 0 && count < capacity; i += step, --left) addAt({0, i});
        } else if (cursor.lane < lanes.size() && shelves && (horizontal || (glide && across(glide->held.key)))) {
            const auto& lane = lanes[cursor.lane];
            const int logical = step * (rtl && glide && across(glide->held.key) ? -1 : 1);
            const auto show = visible(cursor.lane, y, y + height, lane.offset, lane.offset + width);
            for (int i = logical > 0 ? show.end : show.start - 1, left = page;
                 i >= 0 && i < lane.count && left > 0 && count < capacity; i += logical, --left) addAt({cursor.lane, i});
        } else {
            const auto shownFirst = laneAt(y);
            const auto shownEnd = laneAt(y + height);
            const float lead = shelves ? vy() * leadSeconds : height;
            const float leadTop = std::max(0.f, y - (step < 0 ? lead : 0));
            const float leadBottom = y + height + (step > 0 ? lead : 0);
            const auto start = laneAt(leadTop);
            const auto end = laneAt(leadBottom);
            for (size_t at = 0; at < maxReports && start + at <= end && count < capacity; ++at) {
                const auto laneIndex = step > 0 ? start + at : end - at;
                if (laneIndex >= lanes.size()) continue;
                if (shelves && laneIndex >= shownFirst && laneIndex < shownEnd) continue;
                const auto& lane = lanes[laneIndex];
                const auto show = visible(laneIndex, y, y + height, lane.offset, lane.offset + width);
                const auto next = visible(laneIndex, leadTop, leadBottom, lane.offset, lane.offset + width);
                for (int i = step > 0 ? next.start : next.end - 1, attempts = 0;
                     next.contains(i) && attempts < 2 * page && count < capacity; i += step, ++attempts) {
                    if (!show.contains(i)) addAt({laneIndex, i});
                }
            }
        }
        return count;
    }
};

CollectionEngine::CollectionEngine() noexcept : state(new (std::nothrow) State) {}
CollectionEngine::~CollectionEngine() = default;

void CollectionEngine::setLayout(std::string_view json) noexcept {
    if (!state) return;
    try {
        const Json raw = JsonReader(json).parse();
        const auto gen = serial(raw, "generation");
        if (gen < 0 || (!state->list && gen < state->generation) || raw.get("lanes").kind != Json::Kind::Array) return;
        auto& s = *state;
        const bool same = !s.list && s.generation == gen;
        const std::string activeLane = same && s.cursor.lane < s.lanes.size() ? s.lanes[s.cursor.lane].id : std::string();
        std::vector<Lane> next;
        next.reserve(raw.get("lanes").array.size());
        for (const auto& item : raw.get("lanes").array) {
            auto lane = laneFrom(item);
            if (!lane.id.empty()) next.push_back(std::move(lane));
        }
        const float scale = std::clamp(number(raw, "fontScale", 1), .5f, 4.f);
        const bool rtl = raw.get("rtl").flag();
        const bool shelves = raw.get("mode").string == "rows" || raw.get("horizontal").flag();
        if (same) {
            std::unordered_map<std::string_view, Lane*> previous;
            previous.reserve(s.lanes.size());
            for (auto& old : s.lanes) previous.emplace(old.id, &old);
            for (auto& lane : next) {
                const auto found = previous.find(lane.id);
                if (found == previous.end()) continue;
                auto& old = *found->second;
                lane.remembered = std::clamp(old.remembered, 0, std::max(0, lane.count - 1));
                lane.offset = old.offset;
                lane.target = old.target;
                if (old.count == lane.count) lane.lastRange = old.lastRange;
                lane.cards = std::move(old.cards);
                for (auto it = lane.cards.begin(); it != lane.cards.end();) {
                    if (it->first >= lane.count) {
                        it = lane.cards.erase(it);
                    } else {
                        const auto extent = lane.extent(it->first);
                        if (it->second.size.w != extent.w || it->second.size.h != extent.h ||
                            s.fontScale != scale || s.rtl != rtl) it->second.prepare(extent, rtl, scale);
                        ++it;
                    }
                }
            }
        } else {
            s.y = 0;
            s.targetY.reset();
            s.stop();
            s.applied = s.commandSerial = -1;
            s.actions.clear();
            s.pendingScroll.reset();
            s.lastScroll.reset();
            s.updates.clear();
            s.baseRows.clear();
            s.rowIds.clear();
            s.selectable.clear();
        }
        const auto old = s.cursor;
        s.list = false;
        s.active = true;
        s.generation = gen;
        s.fontScale = scale;
        s.rtl = rtl;
        s.shelves = shelves;
        s.horizontal = raw.get("horizontal").flag();
        s.pager = raw.get("pager").flag();
        s.still = raw.get("reduceMotion").flag();
        s.topInset = nonnegative(raw, "insetTop");
        s.bottomInset = nonnegative(raw, "insetBottom");
        s.placeholder = colour(raw.get("placeholder").get("backgroundColor"), 0x252830ff);
        s.placeholderRadius = nonnegative(raw.get("placeholder"), "borderRadius", 8);
        s.lanes = std::move(next);
        const auto index = s.laneIndex(activeLane);
        if (index < s.lanes.size() && (s.lanes[index].count || s.lanes[index].headingPress)) {
            const auto& lane = s.lanes[index];
            s.cursor = {index, std::clamp(old.index, lane.headingPress ? -1 : 0, std::max(lane.count - 1, -1))};
        } else {
            s.cursor = s.first();
        }
        if (!same || s.cursor != old) {
            s.stop();
            s.focusPending = true;
        }
        for (size_t i = 0; i < s.rangeCount; ++i) {
            // Lane ordinals can change within the same generation. Re-report
            // any queued range from its new position before sending it to JS.
            if (s.pendingRanges[i].lane < s.lanes.size()) s.lanes[s.pendingRanges[i].lane].lastRange = {};
        }
        s.rangeCount = 0;
        s.updateGeometry();
        s.applyCommand();
        if (!s.pendingPatches.empty()) {
            const auto pending = std::exchange(s.pendingPatches, {});
            setPatches(pending);
        }
    } catch (...) {}
}

void CollectionEngine::setPatches(std::string_view json) noexcept {
    if (!state || json.empty()) return;
    try {
        const Json raw = JsonReader(json).parse();
        if (raw.kind != Json::Kind::Array) return;
        auto& s = *state;
        bool wait = false;
        const auto priorSequence = s.applied;
        for (const auto& batch : raw.array) {
            const auto gen = serial(batch, "generation");
            const auto seq = serial(batch, "sequence");
            if (s.list || gen > s.generation) { wait |= gen >= 0; continue; }
            if (gen != s.generation || seq <= s.applied) continue;
            const auto& pages = batch.get("pages").array;
            const bool missingLane = std::any_of(pages.begin(), pages.end(), [&](const Json& page) {
                const auto index = s.laneIndex(page.get("lane").string);
                return index == s.lanes.size() && std::any_of(page.get("cards").array.begin(), page.get("cards").array.end(),
                    [](const Json& value) { return value.kind == Json::Kind::Object; });
            });
            if (missingLane) {
                // A same-generation layout may append lanes before the props are
                // committed. Do not acknowledge any later patch out of order.
                wait = true;
                break;
            }
            for (const auto& page : batch.get("pages").array) {
                const auto index = s.laneIndex(page.get("lane").string);
                if (index >= s.lanes.size()) continue;
                auto& lane = s.lanes[index];
                int at = integer(page, "start");
                for (const auto& rawCard : page.get("cards").array) {
                    if (at >= 0 && at < lane.count) {
                        const bool selected = s.cursor == Position{index, at};
                        if (rawCard.kind == Json::Kind::Null) {
                            lane.cards.erase(at);
                            if (selected) s.focusPending = true;
                        } else if (rawCard.kind == Json::Kind::Object) {
                            auto card = cardFrom(rawCard);
                            card.prepare(lane.extent(at), s.rtl, s.fontScale);
                            const auto* old = lane.at(at);
                            if (selected && (!old || old->id != card.id)) s.focusPending = true;
                            lane.cards.insert_or_assign(at, std::move(card));
                        }
                    }
                    ++at;
                }
            }
            s.applied = seq;
            s.dirty = true;
        }
        if (wait) s.pendingPatches = json;
        if (s.applied > priorSequence) {
            Event ack{};
            ack.type = Event::Type::Applied;
            ack.generation = s.generation;
            ack.sequence = s.applied;
            if (!s.actions.empty() && s.actions.back().type == Event::Type::Applied) s.actions.back() = std::move(ack);
            else s.actions.push_back(std::move(ack));
        }
    } catch (...) {}
}

void CollectionEngine::setCommand(std::string_view json) noexcept {
    if (!state || json.empty()) return;
    try {
        const Json raw = JsonReader(json).parse();
        auto& s = *state;
        const auto gen = serial(raw, "generation");
        const auto version = serial(raw, "serial");
        if (gen < 0 || gen < s.generation || version < 0 || (gen == s.generation && version <= s.commandSerial)) return;
        if (s.command && (s.command->generation > gen || (s.command->generation == gen && s.command->serial >= version))) return;
        s.command = Command{gen, version, raw.get("lane").string,
            raw.get("index").kind == Json::Kind::Number ? std::optional<int>(integer(raw, "index")) : std::nullopt,
            raw.get("offset").kind == Json::Kind::Number ? std::optional<float>(number(raw, "offset")) : std::nullopt,
            raw.get("animated").flag()};
        s.applyCommand();
    } catch (...) {}
}

void CollectionEngine::setListData(std::string_view json) noexcept {
    if (!state) return;
    try {
        const Json raw = JsonReader(json).parse();
        auto& s = *state;
        const auto generation = serial(raw, "generation");
        const auto& rows = raw.get("rows");
        if (generation < 0 || (s.list && generation <= s.generation) || rows.kind != Json::Kind::Array) return;
        const std::string prior = s.list && s.hasCursor() ? s.rowAt(s.cursor.index).id : std::string();
        std::vector<ListRow> lineup;
        lineup.reserve(rows.array.size());
        for (const auto& row : rows.array) lineup.push_back(listRowFrom(row));
        if (!s.list) {
            s.y = 0;
            s.topInset = s.bottomInset = 0;
            s.header = 0;
        }
        s.list = true;
        s.horizontal = false;
        s.active = s.listActive;
        s.rtl = s.listRtl;
        s.still = s.listStill;
        s.fontScale = s.listFontScale;
        s.topInset = s.listTop;
        s.bottomInset = s.listBottom;
        s.lanes.clear();
        s.rangeCount = 0;
        s.baseRows = std::move(lineup);
        s.updates.clear();
        s.actions.clear();
        s.pendingScroll.reset();
        s.lastScroll.reset();
        s.generation = generation;
        s.updateSerial = -1;
        s.indexList();
        const int index = s.lookup(prior);
        s.cursor = {0, index >= 0 && s.rowAt(index).selectable() ? index : s.initialRow()};
        s.stop();
        s.updateGeometry();
        if (s.hasCursor()) s.reveal(s.cursor, false);
        s.focusPending = true;
        if (!s.pendingUpdates.empty()) {
            const auto next = std::exchange(s.pendingUpdates, {});
            setListUpdates(next);
        }
    } catch (...) {}
}

void CollectionEngine::setListUpdates(std::string_view json) noexcept {
    if (!state || json.empty()) return;
    try {
        const Json raw = JsonReader(json).parse();
        auto& s = *state;
        const auto base = serial(raw, "base");
        const auto gen = serial(raw, "generation");
        if (base < 0 || gen < 0) return;
        if (!s.list || base > s.generation) { s.pendingUpdates = json; return; }
        if (base != s.generation || gen <= s.updateSerial) return;
        std::unordered_map<int, ListRow> next;
        // Overrides affect rendered rows independently of the base lineup
        // and cannot change the row identity at their index.
        for (const auto& update : raw.get("updates").array) {
            const auto index = integer(update, "index", -1);
            if (index < 0 || index >= s.rowCount()) continue;
            auto row = listRowFrom(update.get("row"));
            if (row.id == s.baseRows[index].id) next.insert_or_assign(index, std::move(row));
        }
        const bool rebuild = std::any_of(next.begin(), next.end(), [&](const auto& update) {
            return update.second.selectable() != s.baseRows[update.first].selectable();
        }) || std::any_of(s.updates.begin(), s.updates.end(), [&](const auto& update) {
            return update.second.selectable() != s.baseRows[update.first].selectable();
        });
        s.updates = std::move(next);
        if (rebuild) {
            s.indexList();
            if (!s.hasCursor()) {
                s.stop();
                s.select(s.first());
                if (s.hasCursor()) s.reveal(s.cursor);
            }
        }
        s.updateSerial = gen;
        s.dirty = true;
    } catch (...) {}
}

void CollectionEngine::setListPalette(std::string_view json) noexcept {
    if (!state) return;
    try {
        const Json raw = JsonReader(json).parse();
        if (raw.kind != Json::Kind::Object) return;
        state->look = listLookFrom(raw);
        state->updateGeometry();
        if (state->list && state->hasCursor()) state->reveal(state->cursor, false);
    } catch (...) {}
}

void CollectionEngine::setListOptions(std::string_view json) noexcept {
    if (!state) return;
    try {
        const Json raw = JsonReader(json).parse();
        if (raw.kind != Json::Kind::Object) return;
        auto& s = *state;
        const auto previous = s.initialFocus;
        if (raw.get("initialFocus").kind == Json::Kind::String) s.initialFocus = raw.get("initialFocus").string;
        if (raw.get("selected").kind == Json::Kind::String) s.chosen = raw.get("selected").string;
        s.listActive = raw.get("active").flag(s.listActive);
        s.trap = raw.get("trap").flag(s.trap);
        s.listRtl = raw.get("rtl").flag(s.listRtl);
        s.listStill = raw.get("still").flag(s.listStill);
        s.dismissible = raw.get("dismissible").flag(s.dismissible);
        s.hasRowMenu = raw.get("hasRowMenu").flag(s.hasRowMenu);
        s.observeFocus = raw.get("observeFocus").flag(s.observeFocus);
        s.observeWindow = raw.get("observeWindow").flag(s.observeWindow);
        s.listColumns = std::clamp(integer(raw, "columns", s.listColumns), 1, 4096);
        s.listBottom = nonnegative(raw, "bottomPadding", s.listBottom);
        s.listTop = nonnegative(raw, "topInset", s.listTop);
        s.listFontScale = std::clamp(number(raw, "fontScale", s.listFontScale), .5f, 4.f);
        const auto toTop = serial(raw, "toTop", s.toTop);
        if (!s.list) {
            s.toTop = toTop;
            return;
        }
        s.active = s.listActive;
        s.rtl = s.listRtl;
        s.still = s.listStill;
        s.bottomInset = s.listBottom;
        s.topInset = s.listTop;
        s.fontScale = s.listFontScale;
        if (!s.active) {
            s.stop();
            s.focused = false;
        }
        if (s.list && (previous != s.initialFocus || !s.hasCursor())) {
            s.select({0, s.initialRow()});
            if (s.hasCursor()) s.reveal(s.cursor, false);
        }
        if (toTop > s.toTop) {
            if (s.toTop >= 0 && s.list) {
                s.stop();
                s.targetY.reset();
                s.y = 0;
                s.select({0, s.selectable.empty() ? -1 : s.selectable.front()});
            }
            s.toTop = toTop;
        }
        s.updateGeometry();
    } catch (...) {}
}

void CollectionEngine::setSize(float width, float height, float density) noexcept {
    if (!state || !std::isfinite(width) || !std::isfinite(height) || !std::isfinite(density) || density <= 0) return;
    auto& s = *state;
    const bool wasMeasured = s.measured();
    s.density = density;
    s.width = std::clamp(width / density, 0.f, 100000.f);
    s.height = std::clamp(height / density, 0.f, 100000.f);
    s.updateGeometry();
    if (!wasMeasured && s.list && s.hasCursor()) s.reveal(s.cursor, false);
    s.applyCommand();
}

void CollectionEngine::setHeaderHeight(float points) noexcept {
    if (!state || !std::isfinite(points)) return;
    auto& s = *state;
    s.header = std::clamp(points, 0.f, 100000.f);
    s.updateGeometry();
}

bool CollectionEngine::key(Key key, bool down, int64_t ns) noexcept {
    if (!state || !state->focused || !state->active || !state->measured()) return false;
    auto& s = *state;
    try {
        if (key == Key::Back) {
            if (!s.list || !s.dismissible) return false;
            if (down) s.backDown = true;
            else if (std::exchange(s.backDown, false)) s.announce(Event::Type::Close);
            return true;
        }
        if (key == Key::Select || key == Key::Menu) {
            if (!s.hasCursor()) return s.trap;
            if (key == Key::Menu) {
                if (down) s.menuDown = true;
                else if (std::exchange(s.menuDown, false)) s.press(true);
            } else if (down && !s.pressed) {
                s.pressed = ns;
                s.longFired = false;
            } else if (!down && s.pressed) {
                const double duration = static_cast<double>(ns) - *s.pressed;
                const bool longPress = duration >= longPressNs && (!s.list || s.hasRowMenu);
                if (!s.longFired) s.press(longPress);
                s.pressed.reset();
            }
            return true;
        }
        if (!s.hasCursor()) return s.trap;
        if (s.edgeDown == key) {
            if (!down) s.edgeDown.reset();
            return s.trap || !s.list;
        }
        if (!down) {
            if (!s.glide || s.glide->held.key != key) return false;
            const auto old = *s.glide;
            s.glide.reset();
            if (old.held.elapsed(ns) < tapNs) {
                if (const auto next = s.destination(old.initial, key)) {
                    s.select(*next);
                    s.reveal(*next);
                }
            }
            s.dirty = s.report = s.focusPending = true;
            return true;
        }
        if (s.glide && s.glide->held.key == key) return true;
        if (!s.destination(s.cursor, key)) {
            s.glide.reset();
            s.edgeDown = key;
            if (!s.list || !s.trap) s.announce(Event::Type::ReachEdge, key);
            if (key == Key::Up && s.header > 0 && !s.list && !s.horizontal) {
                s.targetY.reset();
                s.y = 0;
                s.dirty = s.report = true;
            }
            return s.trap || !s.list;
        }
        s.targetY.reset();
        if (!s.list) s.lanes[s.cursor.lane].target.reset();
        const float point = across(key) ? s.centerX(s.cursor) : s.centerY(s.cursor);
        s.glide = Glide{{key, ns, ns}, s.cursor, point};
        s.report = true;
        return true;
    } catch (...) { return false; }
}

void CollectionEngine::focus(bool focused) noexcept {
    if (!state || state->focused == focused) return;
    auto& s = *state;
    try {
        s.focused = focused && s.active;
        if (s.focused) {
            if (!s.hasCursor()) s.cursor = s.first();
            s.focusPending = true;
        } else {
            s.stop();
            if (!s.list) s.announce(Event::Type::ItemBlur);
        }
        s.dirty = s.report = true;
    } catch (...) {}
}

bool CollectionEngine::hasEntry() const noexcept {
    if (!state || !state->active) return false;
    const auto entry = state->first();
    return state->list ? entry.index >= 0 && entry.index < state->rowCount() : entry.lane < state->lanes.size();
}

void CollectionEngine::activate() noexcept {
    if (!state || !state->active || !state->measured()) return;
    try { state->press(false); } catch (...) {}
}

bool CollectionEngine::advance(int64_t ns) noexcept {
    if (!state) return false;
    try { return state->step(ns); } catch (...) { return false; }
}

void CollectionEngine::draw(DrawSink& sink) noexcept {
    if (!state) return;
    try { state->draw(sink, nullptr); } catch (...) {}
}

void CollectionEngine::draw(DrawSink& sink, PaintExtras& extras) noexcept {
    if (!state) return;
    try { state->draw(sink, &extras); } catch (...) {}
}

std::vector<Event> CollectionEngine::takeEvents() noexcept {
    if (!state) return {};
    auto& s = *state;
    try {
        if (s.actions.empty() && s.rangeCount == 0 && !s.pendingScroll) return {};
        auto events = std::exchange(s.actions, {});
        events.reserve(events.size() + s.rangeCount + !!s.pendingScroll);
        for (size_t i = 0; i < s.rangeCount; ++i) {
            const auto& range = s.pendingRanges[i];
            if (range.lane >= s.lanes.size()) continue;
            Event event{};
            event.type = Event::Type::Range;
            event.generation = s.generation;
            event.lane = s.lanes[range.lane].id;
            event.start = range.span.start;
            event.end = range.span.end;
            events.push_back(std::move(event));
        }
        s.rangeCount = 0;
        if (s.pendingScroll) {
            const auto& note = *s.pendingScroll;
            Event event{};
            event.type = s.list ? Event::Type::Window : Event::Type::Scroll;
            event.generation = s.generation;
            event.offset = note.offset;
            event.index = note.index;
            event.first = note.index;
            event.last = note.last;
            if (s.list) event.height = note.viewport;
            else event.width = note.viewport;
            event.contentWidth = note.content;
            events.push_back(std::move(event));
            s.pendingScroll.reset();
        }
        return events;
    } catch (...) { return {}; }
}

size_t CollectionEngine::imageRequests(ImageRequest* out, size_t capacity) const noexcept {
    return state ? state->images(out, capacity) : 0;
}

void CollectionEngine::setImageReady(std::string_view key, bool ready) noexcept {
    if (!state || key.empty()) return;
    try {
        auto& cache = state->ready;
        const auto found = cache.find(key);
        const auto failed = state->unavailable.find(key);
        if (failed != state->unavailable.end()) state->unavailable.erase(failed);
        if (ready && found == cache.end()) {
            cache.emplace(key);
            state->dirty = true;
        } else if (!ready && found != cache.end()) {
            cache.erase(found);
            state->dirty = true;
        }
    } catch (...) {}
}

void CollectionEngine::setImageUnavailable(std::string_view key) noexcept {
    if (!state || key.empty()) return;
    try { state->unavailable.emplace(key); } catch (...) {}
}

bool CollectionEngine::visibleShelfReady() const noexcept {
    return !state || !state->horizontal || state->lanes.empty() ||
        (state->measured() && state->shelfReady(0));
}

std::string_view CollectionEngine::accessibilityLabel() const noexcept {
    if (!state || !state->hasCursor()) return {};
    const auto& s = *state;
    if (s.list) {
        const auto& row = s.rowAt(s.cursor.index);
        return row.label.empty() ? row.title : row.label;
    }
    const auto& lane = s.lanes[s.cursor.lane];
    if (s.cursor.index < 0) return lane.heading;
    const auto* card = lane.at(s.cursor.index);
    return card ? std::string_view(card->label) : std::string_view{};
}

float CollectionEngine::headerOffset() const noexcept {
    return state && !state->list && !state->horizontal ? -state->y : 0;
}

} // namespace vela::collection
