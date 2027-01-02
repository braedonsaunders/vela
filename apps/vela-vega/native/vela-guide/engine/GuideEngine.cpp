#include "GuideEngine.h"
#include "GuideJson.h"
#include "../../common/Colour.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <limits>
#include <new>
#include <optional>
#include <unordered_set>
#include <utility>

namespace vela::guide {
namespace {

using detail::Json;
using detail::JsonReader;

constexpr double millisecondsPerMinute = 60000.0;
constexpr double endInset = 0.01;

struct Range {
    double from;
    double to;
};

void include(std::vector<Range>& ranges, Range incoming) {
    if (incoming.to <= incoming.from) return;
    const auto first = std::lower_bound(ranges.begin(), ranges.end(), incoming.from,
        [](const Range& range, double from) { return range.to < from; });
    auto last = first;
    while (last != ranges.end() && last->from <= incoming.to) {
        incoming.from = std::min(incoming.from, last->from);
        incoming.to = std::max(incoming.to, last->to);
        ++last;
    }
    if (first == last) ranges.insert(first, incoming);
    else {
        ranges.erase(std::next(first), last);
        *first = incoming;
    }
}

void removeCoverage(std::vector<Range>& ranges, Range cleared) {
    if (cleared.to <= cleared.from) return;
    for (size_t i = 0; i < ranges.size();) {
        auto& range = ranges[i];
        if (range.from >= cleared.to) break;
        if (range.to <= cleared.from) {
            ++i;
        } else if (range.from < cleared.from && range.to > cleared.to) {
            const auto end = range.to;
            range.to = cleared.from;
            ranges.insert(ranges.begin() + i + 1, {cleared.to, end});
            break;
        } else if (range.from < cleared.from) {
            range.to = cleared.from;
            ++i;
        } else if (range.to > cleared.to) {
            range.from = cleared.to;
            break;
        } else {
            ranges.erase(ranges.begin() + i);
        }
    }
}

bool covers(const std::vector<Range>& ranges, double from, double to) {
    const auto it = std::upper_bound(ranges.begin(), ranges.end(), from,
        [](double minute, const Range& range) { return minute < range.from; });
    return it != ranges.begin() && std::prev(it)->to >= to;
}

using native::colour;

RGBA over(RGBA foreground, RGBA background) {
    const unsigned alpha = foreground & 255;
    RGBA result = 255;
    for (const int shift : {8, 16, 24}) {
        const auto a = (foreground >> shift) & 255;
        const auto b = (background >> shift) & 255;
        result |= ((a * alpha + b * (255 - alpha) + 127) / 255) << shift;
    }
    return result;
}

struct ChannelFailure {
    std::string label, sign;
    RGBA fill, ink, railInk, railOnInk;
    float minSize, tileFraction, inset;
};

struct Channel {
    std::string id, name, number, logo, group, monogram, failing;
    bool favourite = false;
};

Channel channelFrom(const Json& raw) {
    Channel result;
    result.id = raw.get("id").string;
    result.name = raw.get("name").string;
    result.number = raw.get("number").string;
    result.logo = raw.get("logo").string;
    result.group = raw.get("group").string;
    result.favourite = raw.get("favourite").flag();
    result.failing = raw.get("failing").string;
    // Keep UTF-8 codepoints intact in channel initials.
    size_t count = 0;
    for (unsigned char byte : result.name) {
        if ((byte & 0xc0) != 0x80 && ++count > 2) break;
        result.monogram.push_back(static_cast<char>(byte < 128 ? std::toupper(byte) : byte));
    }
    return result;
}

struct Cell {
    double start, end;
    std::string id, title, detail, label, recording;
    RGBA tone = 0;
    bool airing = false;
    bool replay = false;
    struct Clock { std::string name, startLabel; double replayUntil; bool details; };
    std::optional<Clock> clock;
};

struct Row {
    std::vector<Cell> cells;
    std::vector<double> ends;
    std::vector<Range> coverage;
    std::vector<Range> unavailable;
    std::string group;
    std::optional<std::string> logo;
    std::optional<float> progress;
    std::optional<bool> favourite;
    int revision = 0;

    size_t firstEndingAfter(double absoluteMinute) const {
        return std::upper_bound(ends.begin(), ends.end(), absoluteMinute) - ends.begin();
    }

    const Cell* at(double absoluteMinute) const {
        for (size_t i = firstEndingAfter(absoluteMinute); i < cells.size(); ++i) {
            if (cells[i].start > absoluteMinute) break;
            if (cells[i].end > absoluteMinute) return &cells[i];
        }
        return nullptr;
    }

    void indexCells() {
        std::stable_sort(cells.begin(), cells.end(), [](const Cell& a, const Cell& b) { return a.start < b.start; });
        ends.resize(cells.size());
        double end = -std::numeric_limits<double>::infinity();
        for (size_t i = 0; i < cells.size(); ++i) ends[i] = end = std::max(end, cells[i].end);
    }
};

struct Tick {
    double minute;
    std::string label, shortLabel;
    bool hour;
};

struct Day {
    double at;
    int offset;
    std::string label, shortLabel;
};

void upperDay(std::string& label) {
    for (char& c : label) {
        if (static_cast<unsigned char>(c) < 128) c = static_cast<char>(std::toupper(c));
    }
}

struct Style {
    RGBA background = 0x090b0eff, surface = 0x15191eff, rail = background, railOn = surface;
    RGBA ruler = background, ink = 0xffffffff, secondary = 0xb3b7baff, accent = ink;
    RGBA separator = 0xffffff18, logo = separator, cell = separator, selected = 0xffffff32;
    RGBA hourLine = 0xffffff16, halfLine = 0xffffff08, edge = separator, edgeStrong = edge;
    RGBA nowLine = 0xef4444ff, nowPill = nowLine, nowInk = ink, track = separator;
    RGBA live = cell, fill = 0xffffff20, programmeInk = ink, liveInk = ink, detailInk = secondary;
    float radius = 8, logoRadius = 8, titleSize = 18.2f, detailSize = 15.6f;
    bool small = false;
    std::string font, medium, bold, titleFont;
};

struct Data {
    double startsAt = 0;
    double origin = 0; // Absolute minutes keep cached cells stable across prepends and day changes.
    double minutes = 1;
    double now = -1;
    std::optional<double> clockMinute;
    Json clockFormat;
    float scale = 4, row = 96, rail = 320, ruler = 44;
    std::vector<Tick> ticks;
    std::vector<Day> days;
    bool nameMotion = false;
    std::vector<Range> loaded;
    bool hasLoadedRanges = false;
    std::string dayLabel, nowLabel, emptyLabel, watch, minutesLeft;
    std::vector<Json> digits;
    mutable std::unordered_map<int, std::string> remainingLabels;
    Style look;
    std::unordered_map<std::string, ChannelFailure> channelFailures;
};

float dimension(const Json& raw, float fallback, double low = 0, double high = 100000) {
    return static_cast<float>(std::clamp(raw.numeric(fallback), low, high));
}

Data dataFrom(const Json& raw) {
    Data data;
    for (const auto& [key, status] : raw.get("channelFailures").object) {
        const auto fill = colour(status.get("fill"), 0);
        data.channelFailures.emplace(key, ChannelFailure{status.get("label").string, status.get("sign").string,
            fill, colour(status.get("ink"), 0), colour(status.get("railInk"), fill), colour(status.get("railOnInk"), fill),
            dimension(status.get("minSize"), 12, 1, 24), dimension(status.get("tileFraction"), 1.0 / 3, 0, 1),
            dimension(status.get("inset"), 3, 0, 12)});
    }
    data.startsAt = raw.get("startsAt").numeric();
    data.origin = data.startsAt / millisecondsPerMinute;
    data.minutes = std::clamp(raw.get("minutes").numeric(1), 1.0, 1e7);
    data.now = raw.get("now").numeric(-1);
    const auto& clock = raw.get("androidClock");
    if (clock.kind == Json::Kind::Object) {
        data.clockMinute = raw.get("clockAt").numeric(data.startsAt + data.now * millisecondsPerMinute) / millisecondsPerMinute;
        data.minutesLeft = clock.get("minutesLeft").string;
    }
    data.row = dimension(raw.get("row"), 96, 1);
    data.rail = dimension(raw.get("rail"), 320);
    data.scale = dimension(raw.get("scale"), 4, 0.01);
    data.dayLabel = raw.get("dayLabel").string;
    upperDay(data.dayLabel);
    for (const auto& item : raw.get("days").array) {
        const auto at = item.get("at").numeric();
        const auto offset = item.get("offset").numeric();
        if (!std::isfinite(at) || !std::isfinite(offset) || offset < -366 || offset > 366 || std::trunc(offset) != offset) continue;
        Day day{at, static_cast<int>(offset), item.get("label").string, item.get("shortLabel").string};
        upperDay(day.label);
        upperDay(day.shortLabel);
        data.days.push_back(std::move(day));
    }
    data.nameMotion = raw.get("nameMotion").flag();
    data.nowLabel = raw.get("nowLabel").string;
    data.emptyLabel = raw.get("emptyLabel").string;
    const Json& chrome = raw.get("chrome");
    const Json& options = raw.get("android");
    const Json& extra = options.get("colours");
    const auto& drawings = raw.get("drawings").array;
    static const Json missing;
    const Json& drawingStyle = raw.get("drawingStyle");
    const Json& sample = drawingStyle.kind == Json::Kind::Object ? drawingStyle : drawings.empty() ? missing : drawings.front();
    const Json& drawing = sample.get("colours");

    auto& s = data.look;
    s.background = colour(chrome.get("background"), s.background);
    s.surface = colour(chrome.get("surface"), s.surface);
    s.rail = colour(chrome.get("rail"), s.background);
    s.railOn = colour(chrome.get("railOn"), s.surface);
    s.separator = colour(chrome.get("separator"), s.separator);
    s.logo = colour(chrome.get("logo"), s.logo);
    s.ink = colour(chrome.get("ink"), s.ink);
    s.secondary = colour(chrome.get("secondary"), s.secondary);
    s.accent = colour(chrome.get("accent"), s.ink);
    s.ruler = colour(extra.get("ruler"), s.background);
    s.cell = colour(extra.get("cell"), colour(drawing.get("cell"), s.cell));
    s.selected = colour(extra.get("selected"), s.selected);
    s.track = colour(extra.get("track"), s.separator);
    s.hourLine = colour(extra.get("hourLine"), s.hourLine);
    s.halfLine = colour(extra.get("halfLine"), s.halfLine);
    s.edge = colour(extra.get("edge"), s.separator);
    s.edgeStrong = colour(extra.get("edgeStrong"), s.edge);
    s.nowLine = colour(extra.get("nowLine"), colour(chrome.get("now"), s.nowLine));
    s.nowPill = colour(extra.get("nowPill"), s.nowLine);
    s.nowInk = colour(extra.get("nowInk"), s.nowInk);
    s.live = colour(drawing.get("live"), s.cell);
    s.fill = colour(drawing.get("fill"), s.fill);
    s.programmeInk = colour(drawing.get("ink"), s.ink);
    s.liveInk = colour(drawing.get("accent"), s.ink);
    s.detailInk = colour(drawing.get("secondary"), s.secondary);
    s.small = options.get("small").flag();
    s.radius = dimension(options.get("radius"), dimension(sample.get("radius"), 8));
    s.logoRadius = dimension(options.get("logoRadius"), 8);
    s.font = options.get("font").string;
    s.medium = options.get("mediumFont").string;
    s.bold = options.get("boldFont").string;
    s.titleFont = sample.get("font").string;
    if (s.titleFont.empty()) s.titleFont = s.medium;
    s.titleSize = dimension(sample.get("titleSize"), s.titleSize, 1);
    s.detailSize = dimension(sample.get("detailSize"), s.detailSize, 1);
    data.ruler = dimension(options.get("ruler"), 44);
    data.watch = options.get("watch").string;
    if (data.watch.empty()) data.watch = raw.get("watchLabel").string;

    for (const auto& tick : raw.get("ticks").array) {
        data.ticks.push_back({tick.get("minute").numeric(), tick.get("label").string, tick.get("shortLabel").string, tick.get("hour").flag()});
    }
    std::sort(data.ticks.begin(), data.ticks.end(), [](const Tick& a, const Tick& b) { return a.minute < b.minute; });
    const auto& ranges = raw.get("loadedRanges");
    data.hasLoadedRanges = ranges.kind == Json::Kind::Array;
    for (const auto& range : ranges.array) include(data.loaded, {range.get("from").numeric(), range.get("to").numeric()});
    return data;
}

std::string substitute(std::string text, std::string_view token, std::string_view value) {
    const auto at = text.find(token);
    if (at != std::string::npos) text.replace(at, token.size(), value);
    return text;
}

std::string localizedDigits(int number, const std::vector<Json>& digits) {
    auto plain = std::to_string(number);
    if (digits.size() != 10) return plain;
    std::string localized;
    for (const char digit : plain) {
        if (digit >= '0' && digit <= '9') localized += digits[digit - '0'].string;
        else localized += digit;
    }
    return localized;
}

std::string localTime(double time, const Json& format) {
    const auto& hours = format.get("hours").array;
    if (hours.size() != 24 || !std::isfinite(time)) return {};
    const auto minute = std::floor(time / millisecondsPerMinute);
    double offset = 0;
    for (const auto& change : format.get("offsets").array) {
        if (change.array.size() != 2 || change.array[0].numeric() > minute) break;
        offset = change.array[1].numeric();
    }
    const auto wall = static_cast<int>(std::fmod(std::fmod(minute + offset, 1440.0) + 1440.0, 1440.0));
    const auto& hour = hours[wall / 60].array;
    if (hour.size() != 2) return {};
    const auto rest = wall % 60;
    const auto& digits = format.get("digits").array;
    return hour[0].string + (rest < 10 ? localizedDigits(0, digits) : "") +
        localizedDigits(rest, digits) + hour[1].string;
}

std::vector<Cell> readCells(const Json& raw, const Json& drawing, const Json& format, const Data& data) {
    std::unordered_map<std::string, const Json*> labels;
    for (const auto& cell : drawing.get("cells").array) labels.emplace(cell.get("id").string, &cell);
    std::vector<Cell> incoming;
    static const Json missing;
    for (const auto& geometry : raw.get("cells").array) {
        const auto& id = geometry.get("id").string;
        const double start = geometry.get("at").numeric() + data.origin;
        const double end = start + geometry.get("span").numeric();
        if (id.empty() || end <= start || !std::isfinite(end)) continue;
        const auto& facts = geometry.get("facts").array;
        if (facts.size() == 6) {
            const auto& name = geometry.get("name").string;
            const auto first = localTime(facts[0].numeric(), format);
            const bool details = (end - start) * data.scale > 110;
            std::string detail;
            if (details) {
                const auto last = localTime(facts[1].numeric(), format);
                if (!first.empty() && !last.empty()) {
                    detail = substitute(substitute(format.get("interval").string, "{start}", first), "{end}", last);
                }
                const auto season = facts[3].numeric(), episode = facts[4].numeric();
                if (season > 0 && episode > 0 && season <= 1000000 && episode <= 1000000) {
                    if (!detail.empty()) detail += " · ";
                    detail += substitute(substitute(format.get("episode").string, "{season}",
                        localizedDigits(static_cast<int>(season), data.digits)), "{episode}",
                        localizedDigits(static_cast<int>(episode), data.digits));
                }
                if (!facts[2].string.empty()) {
                    if (!detail.empty()) detail += " · ";
                    detail += facts[2].string;
                }
            }
            auto tone = colour(geometry.get("tone"), 0);
            tone = (tone & 0xffffff00) | ((tone & 255) * 9 / 10);
            incoming.push_back({start, end, id, end - start >= 10 ? name : "", std::move(detail), "",
                geometry.get("recording").string, tone, false, false,
                Cell::Clock{name, first, facts[5].numeric() / millisecondsPerMinute, details}});
            continue;
        }
        const auto it = labels.find(id);
        const auto& label = it == labels.end() ? missing : *it->second;
        const auto& flags = label.get("android");
        const bool android = flags.kind == Json::Kind::Object;
        RGBA tone = colour(label.get("tone"), 0);
        tone = (tone & 0xffffff00) | static_cast<RGBA>((tone & 255) * (flags.get("dimTone").flag() ? 0.5 : 0.9));
        incoming.push_back({start, end, id, (android ? flags : label).get("title").string,
            label.get("detail").string, (android ? flags : label).get("label").string,
            (android ? flags : label).get("recording").string, tone, label.get("airing").flag(),
            (android ? flags : label).get("replay").flag(), {}});
        const auto& clock = label.get("clock");
        if (clock.kind == Json::Kind::Object) {
            incoming.back().clock = Cell::Clock{clock.get("name").string, clock.get("startLabel").string,
                clock.get("replayUntil").numeric() / millisecondsPerMinute, clock.get("details").flag()};
        }
    }
    return incoming;
}

void updateRow(Row& row, const Json& raw, const Json& drawing, const Data& data, std::vector<Cell> incoming) {
    const auto& logo = raw.get("logo");
    if (logo.kind == Json::Kind::String) row.logo = logo.string;
    const auto& rail = raw.get("android");
    if (rail.get("favourite").kind == Json::Kind::Boolean) row.favourite = rail.get("favourite").flag();
    if (rail.get("group").kind == Json::Kind::String) row.group = rail.get("group").string;
    if (rail.get("progress").kind == Json::Kind::Number) {
        row.progress = static_cast<float>(std::clamp(rail.get("progress").numeric() / 100.0, 0.0, 1.0));
    } else {
        row.progress.reset();
    }
    std::unordered_set<std::string_view> ids;
    for (const auto& cell : incoming) ids.insert(cell.id);
    const double from = drawing.get("originX").numeric() / data.scale;
    const double to = from + drawing.get("width").numeric() / data.scale;
    const bool unavailable = rail.get("unavailable").flag(raw.get("unavailable").flag());
    const bool loaded = raw.get("loaded").flag() || unavailable;
    const bool knownEmpty = loaded && !unavailable && !raw.get("listed").flag(rail.get("listed").flag());
    // A time window can still be pending at its far edge with cells already prepared inside it.
    // These cells are safe to approach while the rest of the window stays pending.
    if (!loaded) for (const auto& cell : incoming) include(row.coverage, {cell.start, cell.end});
    // A pending response can contain partial listings. Keep previously prepared
    // cells and only replace entries actually supplied by that response.
    if (!incoming.empty() || (knownEmpty && !row.cells.empty() && to > from)) {
        row.cells.erase(std::remove_if(row.cells.begin(), row.cells.end(), [&](const Cell& cell) {
            if (ids.count(cell.id) && cell.end > data.origin + from && cell.start < data.origin + to) return true;
            // Only a confirmed interior replacement can invalidate previous cells.
            // Retain boundary programmes because the payload is a sliding window.
            return (knownEmpty || (loaded && !incoming.empty())) &&
                cell.start >= data.origin + from && cell.end <= data.origin + to &&
                (!data.hasLoadedRanges || covers(data.loaded, cell.start - data.origin, cell.end - data.origin));
        }), row.cells.end());
        row.cells.insert(row.cells.end(), std::make_move_iterator(incoming.begin()), std::make_move_iterator(incoming.end()));
        row.indexCells();
    }
    if (!loaded) return;
    const auto confirm = [&](Range range) {
        include(row.coverage, range);
        if (unavailable) include(row.unavailable, range);
        else removeCoverage(row.unavailable, range);
    };
    if (!data.hasLoadedRanges) confirm({data.origin + from, data.origin + to});
    else {
        for (const auto& range : data.loaded) {
            confirm({data.origin + std::max(from, range.from), data.origin + std::min(to, range.to)});
        }
    }
}

struct Command {
    std::string channel;
    double minute;
    double startsAt;
    std::optional<double> left;
    bool retain;
};

double bandOffset(double at, double size, double offset, double viewport, double maximum) {
    const double margin = std::min(std::max(size, viewport * 0.18), viewport / 4);
    const double extent = std::min(size, viewport - 2 * margin);
    if (at < offset + margin) offset = at - margin;
    else if (at + extent > offset + viewport - margin) offset = at + extent - viewport + margin;
    return std::clamp(offset, 0.0, maximum);
}

struct Glide {
    Key key;
    int64_t started;
    int64_t lastFrame;
    size_t row;
    double minute;
    double position;
    double loadedEdge = -std::numeric_limits<double>::infinity();
    int64_t waitingSince = 0;
};

constexpr double rowsPerSecond = 9.2;
constexpr double minutesPerSecond = 84;
constexpr double slowdownSeconds = 0.24;
constexpr int64_t noListingsProgressNs = 600000000;

bool horizontal(Key key) { return key == Key::Left || key == Key::Right; }
int directionFor(Key key) { return key == Key::Up || key == Key::Left ? -1 : 1; }
constexpr int64_t tapNs = 145000000;
constexpr double settleDecayNs = 18000000;
constexpr int64_t windowIntervalNs = 100000000;

struct Window {
    int first, last;
    double from, to;
    std::optional<double> requested;
    std::optional<Key> timeDirection;
    std::optional<int> day;
};

bool sameWindow(const Window& a, const Window& b) {
    return a.first == b.first && a.last == b.last && a.from == b.from &&
        a.to == b.to && a.requested == b.requested && a.timeDirection == b.timeDirection && a.day == b.day;
}

struct Canvas {
    DrawSink& sink;
    float density;

    void rect(float x, float y, float w, float h, RGBA colour) const {
        if (w > 0 && h > 0) sink.rect(x * density, y * density, w * density, h * density, colour);
    }
    void round(float x, float y, float w, float h, float radius, RGBA colour, float stroke = 0) const {
        if (w > 0 && h > 0) {
            sink.roundRect(x * density, y * density, w * density, h * density,
                           std::min(radius, std::min(w, h) / 2) * density, colour, stroke * density);
        }
    }
    void line(float x1, float y1, float x2, float y2, RGBA colour, float width) const {
        sink.line(x1 * density, y1 * density, x2 * density, y2 * density, colour, width * density);
    }
    void clip(float x, float y, float w, float h) const {
        sink.pushClip(x * density, y * density, w * density, h * density);
    }
    void pop() const { sink.popClip(); }
    void text(float x, float middle, float w, float size, RGBA rgba, std::string_view font,
              std::string_view value, int weight = 400, TextAlign align = TextAlign::Left) const {
        if (w > 1 && !value.empty()) {
            sink.text(x * density, (middle - size / 2) * density, w * density,
                      {size * density, rgba, font, align, weight}, value);
        }
    }
};

} // namespace

struct GuideEngine::DataPacket {
    Json raw;
    Data data;
    std::unordered_map<std::string_view, const Json*> drawings;
    std::vector<std::vector<Cell>> cells;
};

struct GuideEngine::State {
    std::vector<Channel> channels;
    std::vector<Channel> stagedChannels;
    std::string stagedVersion;
    std::unordered_map<std::string, size_t> index;
    std::unordered_map<std::string, Row> rows;
    int latestDelivery = 0;
    Data data;
    bool hasData = false;
    bool hasChannels = false;
    bool positioned = false;
    bool focused = false;
    bool dirty = true;
    float width = 0, height = 0, density = 1;
    double x = 0, y = 0, minute = 0;
    size_t selected = 0;
    double serial = -std::numeric_limits<double>::infinity();
    std::optional<Command> command;
    std::optional<Glide> held;
    std::optional<double> settleY, settleX;
    std::optional<int64_t> nameRest;
    bool nameChecked = false;

    void resetName() {
        nameRest.reset();
        nameChecked = false;
    }

    const Day* viewportDay() const {
        const double at = data.startsAt + x / data.scale * millisecondsPerMinute;
        for (auto day = data.days.rbegin(); day != data.days.rend(); ++day) {
            if (at >= day->at) return &*day;
        }
        return nullptr;
    }
    std::optional<double> requestedMinute;
    int64_t lastFrame = 0;
    bool selectDown = false;
    bool upExitDown = false;
    bool windowAtRest = true;
    std::optional<int64_t> lastWindowNs;
    std::optional<Window> lastWindow, pendingWindow;
    std::vector<Event> events;


    bool ready() const { return hasData && !channels.empty() && width > 0 && height > 0; }
    float rail() const { return std::min(width, data.rail); }
    float ruler() const { return std::min(height, data.ruler); }
    double timeline() const { return std::max(0.f, width - rail()); }
    double body() const { return std::max(0.f, height - ruler()); }
    double maxX() const { return std::max(0.0, data.minutes * data.scale - timeline()); }
    double maxY() const { return std::max(0.0, channels.size() * static_cast<double>(data.row) - body()); }
    double boundedMinute(double value) const { return std::clamp(value, 0.0, data.minutes - endInset); }
    float timeX(double value) const { return static_cast<float>(rail() + value * data.scale - x); }

    const Row* rowFor(const Channel& channel) const {
        const auto it = rows.find(channel.id);
        return it == rows.end() ? nullptr : &it->second;
    }
    const Cell* selectedCell() const {
        if (channels.empty()) return nullptr;
        const auto* row = rowFor(channels[selected]);
        return row ? row->at(data.origin + minute) : nullptr;
    }
    const ChannelFailure* failureFor(const Channel& channel) const {
        if (channel.failing.empty()) return nullptr;
        const auto status = data.channelFailures.find(channel.failing);
        return status == data.channelFailures.end() ? nullptr : &status->second;
    }

    std::string_view failureLabel() const {
        if (!channels.empty()) {
            if (const auto* failure = failureFor(channels[selected])) return failure->label;
        }
        return {};
    }

    std::string_view label() const {
        if (const auto* cell = selectedCell()) {
            if (!cell->label.empty()) return cell->label;
            if (cell->clock) return cell->clock->name;
        }
        return channels.empty() ? std::string_view{} : std::string_view(channels[selected].name);
    }

    void publishLineup(std::vector<Channel> next) {
        resetName();
        const auto oldChannel = channels.empty() ? std::string() : channels[selected].id;
        const auto oldMinute = minute;
        const std::string oldFailure(failureLabel());
        hasChannels = true;
        setLineup(std::move(next));
        if (ready() && (oldChannel != channels[selected].id || oldMinute != minute || oldFailure != failureLabel())) programme(false);
    }

    void setLineup(std::vector<Channel> next) {
        const auto old = channels.empty() ? std::string() : channels[selected].id;
        const size_t oldIndex = selected;
        std::unordered_map<std::string, size_t> nextIndex;
        nextIndex.reserve(next.size());
        for (size_t i = 0; i < next.size(); ++i) nextIndex.try_emplace(next[i].id, i);
        index = std::move(nextIndex);
        channels = std::move(next);
        lastWindow.reset();
        pendingWindow.reset();
        windowAtRest = true;
        const auto match = index.find(old);
        selected = match != index.end() ? match->second : std::min(selected, channels.empty() ? 0 : channels.size() - 1);
        if (match == index.end()) {
            stopMotion();
        } else if (oldIndex != selected) {
            const auto delta = static_cast<double>(selected) - static_cast<double>(oldIndex);
            y += delta * data.row;
            if (settleY) *settleY += delta * data.row;
            if (held) {
                held->position = std::clamp(held->position + delta, 0.0, static_cast<double>(channels.size() - 1));
                held->row = static_cast<size_t>(std::clamp(held->row + delta, 0.0, static_cast<double>(channels.size() - 1)));
            }
        }
        layout();
    }

    void layout() {
        dirty = true;
        if (!ready()) return;
        if (command && (!command->retain || !positioned)) {
            const auto found = index.find(command->channel);
            const double delta = (command->startsAt - data.startsAt) / millisecondsPerMinute;
            const double target = command->minute + (std::isfinite(delta) ? delta : 0);
            selected = found == index.end() ? 0 : found->second;
            minute = boundedMinute(target);
            x = (command->left ? *command->left + (std::isfinite(delta) ? delta : 0)
                               : minute - timeline() / data.scale / 3) * data.scale;
            y = (selected > 0 ? selected - 1 : 0) * data.row;
            positioned = true;
            if (minute == target && (command->channel.empty() || found != index.end() || hasChannels)) command.reset();
        } else if (!positioned) {
            minute = boundedMinute(data.now);
            x = std::floor((minute - 30) / 30) * 30 * data.scale;
            positioned = true;
        } else {
            command.reset();
        }
        minute = boundedMinute(minute);
        x = std::clamp(x, 0.0, maxX());
        y = std::clamp(y, 0.0, maxY());
        if (settleX) *settleX = std::clamp(*settleX, 0.0, maxX());
        if (settleY) *settleY = std::clamp(*settleY, 0.0, maxY());
    }

    void stopMotion() {
        held.reset();
        settleY.reset();
        settleX.reset();
        selectDown = false;
        upExitDown = false;
    }

    void start(Key key, int64_t ns) {
        command.reset();
        settleY.reset();
        settleX.reset();
        requestedMinute.reset();
        lastWindowNs.reset();
        held = Glide{key, ns, ns, selected, minute, static_cast<double>(selected)};
    }

    bool available(double target) const {
        return target >= 0 && target < data.minutes &&
            (!data.hasLoadedRanges || covers(data.loaded, target, std::nextafter(target, INFINITY)));
    }

    double nextTime(double time, int direction) const {
        const Row* row = rowFor(channels[selected]);
        const double absolute = time + data.origin;
        const Cell* cell = row ? row->at(absolute) : nullptr;
        if (!cell) return time + direction * 60;
        const auto index = cell - row->cells.data();
        const auto adjacent = index + direction;
        if (adjacent >= 0 && static_cast<size_t>(adjacent) < row->cells.size()) {
            const Cell& next = row->cells[adjacent];
            const double target = (direction > 0 ? next.start :
                next.end - std::min(endInset, (next.end - next.start) / 2)) - data.origin;
            if ((target - time) * direction > 0) return target;
        }
        return (direction > 0 ? cell->end : cell->start - endInset) - data.origin;
    }

    void followTime() {
        const double offset = minute * data.scale;
        x = std::clamp(x, std::clamp(offset - timeline() + 1, 0.0, maxX()), std::clamp(offset, 0.0, maxX()));
        settleX = bandOffset(offset, 1, x, timeline(), maxX());
    }

    void tap(const Glide& glide) {
        const int direction = directionFor(glide.key);
        if (horizontal(glide.key)) {
            const double target = nextTime(glide.minute, direction);
            if (available(target)) minute = boundedMinute(target);
            else {
                requestedMinute = target;
                minute = boundedMinute(glide.minute);
            }
            followTime();
            return;
        }
        const double target = std::clamp(static_cast<double>(glide.row) + direction,
                                        0.0, static_cast<double>(channels.size() - 1));
        selected = static_cast<size_t>(target);
        settleY = bandOffset(target * data.row, data.row, y, body(), maxY());
    }

    // Edges are expressed in the direction of travel so fresher coverage
    // always raises the limit. Horizontal travel spends the loaded runway
    // before starting its grace period at the blocked edge.
    static double stepWithinListings(Glide& glide, double edge, double at, double speed,
                                     double seconds, int64_t now) {
        const double runway = std::max(0.0, edge - at);
        if (runway >= speed * slowdownSeconds) {
            glide.waitingSince = 0;
            glide.loadedEdge = edge;
            return speed * seconds;
        }
        if (edge > glide.loadedEdge + endInset) glide.waitingSince = 0;
        glide.loadedEdge = edge;
        if (horizontal(glide.key) && runway > endInset) glide.waitingSince = 0;
        else if (!glide.waitingSince) glide.waitingSince = now;
        if (glide.waitingSince && now - glide.waitingSince >= noListingsProgressNs) return speed * seconds;
        const double velocity = std::clamp(runway / slowdownSeconds, speed / 8, speed);
        return std::min(runway, velocity * seconds);
    }

    double loadedRowEdge(int direction) const {
        const double from = data.origin + x / data.scale;
        const double to = std::min(data.origin + data.minutes, from + timeline() / data.scale);
        const int count = static_cast<int>(channels.size());
        const double visible = body() / data.row;
        const int last = std::min(count - 1, static_cast<int>(std::ceil(y / data.row + visible)) - 1);
        const int first = std::max(0, static_cast<int>(std::floor(y / data.row)));
        int at = direction > 0 ? last : first;
        const int runwayRows = 1 + static_cast<int>(std::ceil(rowsPerSecond * slowdownSeconds));
        for (int i = 0; i <= runwayRows && at >= 0 && at < count; ++i, at += direction) {
            const auto* row = rowFor(channels[static_cast<size_t>(at)]);
            if (row && covers(row->coverage, from, to)) continue;
            if (i == 0) return -std::numeric_limits<double>::infinity();
            // Keep one fully prepared row outside the leading viewport.
            return direction > 0 ? at - visible - 1 : -(at + 2);
        }
        return std::numeric_limits<double>::infinity();
    }

    double loadedTimeEdge(int direction) const {
        const double viewFrom = data.origin + x / data.scale;
        const double viewTo = std::min(data.origin + data.minutes, viewFrom + timeline() / data.scale);
        const double anchor = direction > 0 ? viewFrom : viewTo;
        const auto first = static_cast<size_t>(std::floor(y / data.row));
        const auto last = std::min(channels.size(), static_cast<size_t>(std::ceil((y + body()) / data.row)));
        double edge = std::numeric_limits<double>::infinity();
        for (size_t at = first; at < last; ++at) {
            const auto* row = rowFor(channels[at]);
            if (!row) return -std::numeric_limits<double>::infinity();
            const auto range = std::lower_bound(row->coverage.begin(), row->coverage.end(), anchor,
                [](const Range& r, double value) { return r.to < value; });
            if (range == row->coverage.end() || range->from > anchor) return -std::numeric_limits<double>::infinity();
            const double boundary = direction > 0 ? range->to : range->from;
            if (direction > 0 ? boundary >= data.origin + data.minutes : boundary <= data.origin) continue;
            const auto* cell = row->at(direction > 0 ? std::nextafter(boundary, -INFINITY) : boundary);
            const double reserve = cell ? cell->end - cell->start : 30;
            edge = std::min(edge, direction * (boundary - data.origin) - reserve);
        }
        return edge;
    }

    void stepGlide(int64_t ns) {
        if (!held || ns <= held->lastFrame) return;
        auto& glide = *held;
        const double seconds = std::min(0.05, (static_cast<double>(ns) - glide.lastFrame) / 1e9);
        glide.lastFrame = ns;
        const int direction = directionFor(glide.key);
        if (horizontal(glide.key)) {
            const double before = minute;
            const double leadingMinute = (x + (direction > 0 ? timeline() : 0)) / data.scale;
            // At a timeline boundary the cursor can still move without
            // revealing any additional programme area.
            const double edge = (direction > 0 ? x >= maxX() : x <= 0)
                ? std::numeric_limits<double>::infinity() : loadedTimeEdge(direction);
            const double distance = stepWithinListings(glide, edge, direction * leadingMinute, minutesPerSecond, seconds, ns);
            const double target = before + direction * distance;
            minute = boundedMinute(target);
            x = std::clamp(x + (minute - before) * data.scale, 0.0, maxX());
            if (minute != target || !available(minute)) requestedMinute = minute == target ? target : nextTime(minute, direction);
            else requestedMinute.reset();
            return;
        }
        const double before = glide.position;
        const double edge = (direction > 0 ? y >= maxY() : y <= 0)
            ? std::numeric_limits<double>::infinity() : loadedRowEdge(direction);
        const double distance = stepWithinListings(glide, edge, direction * y / data.row, rowsPerSecond, seconds, ns);
        glide.position = std::clamp(before + direction * distance, 0.0,
                                    static_cast<double>(channels.size() - 1));
        // Start at the current offset, then keep the initial focus position in
        // the viewport. At either bound the cursor keeps moving over the final
        // visible rows with no discontinuity in the scroll offset.
        y = std::clamp(y + (glide.position - before) * data.row, 0.0, maxY());
        selected = static_cast<size_t>(std::round(glide.position));
        if (body() >= data.row) {
            const auto first = static_cast<size_t>(std::ceil(y / data.row));
            const auto last = static_cast<size_t>(std::max(0.0, std::floor((y + body()) / data.row) - 1));
            if (first <= last) selected = std::clamp(selected, first, std::min(last, channels.size() - 1));
        }
    }

    static void settle(double& value, std::optional<double>& target, double elapsed) {
        if (!target) return;
        value += (*target - value) * (1 - std::exp(-elapsed / settleDecayNs));
        if (std::abs(*target - value) < 0.05) {
            value = *target;
            target.reset();
        }
    }

    void programme(bool press) {
        if (!ready() || (!press && held)) return;
        Event event{};
        event.type = Event::Type::Programme;
        event.channel = channels[selected].id;
        if (const auto* cell = selectedCell()) event.id = cell->id;
        event.minute = minute;
        event.startsAt = data.startsAt;
        event.focused = focused;
        event.press = press;
        if (!press && !events.empty() && events.back().type == Event::Type::Programme && !events.back().press) {
            events.back() = std::move(event);
        } else {
            events.push_back(std::move(event));
        }
    }

    void exit(bool navigation) {
        Event event{};
        event.type = Event::Type::Exit;
        event.navigation = navigation;
        events.push_back(std::move(event));
    }

    void reportWindow(int64_t ns) {
        const double targetX = settleX.value_or(x);
        const double targetY = settleY.value_or(y);
        const double left = targetX / data.scale;
        const double right = (targetX + timeline()) / data.scale;
        const auto* day = viewportDay();
        Window window{
            static_cast<int>(std::floor(targetY / data.row / 4) * 4),
            static_cast<int>(std::min(static_cast<double>(channels.size()), std::ceil((targetY + body()) / data.row / 4) * 4)),
            std::floor(left / 30) * 30,
            std::ceil(right / 30) * 30,
            requestedMinute,
            held && horizontal(held->key) ? std::optional<Key>{held->key} : std::nullopt,
            day ? std::optional<int>{day->offset} : std::nullopt,
        };
        const bool trailing = windowAtRest && !held && !settleX && !settleY;
        if (held && window.requested) {
            // Match the window’s half-hour granularity during motion. Release
            // publishes the exact requested minute.
            window.requested = std::floor(*window.requested / 30) * 30;
        }
        const bool canReport = trailing || !lastWindowNs || static_cast<double>(ns) - *lastWindowNs >= windowIntervalNs;
        if (canReport && (trailing || !lastWindow || !sameWindow(*lastWindow, window))) {
            lastWindow = pendingWindow = window;
            lastWindowNs = ns;
            if (trailing) windowAtRest = false;
        }
    }

    bool advance(int64_t ns) {
        const auto oldX = x, oldY = y, oldMinute = minute;
        const auto oldRow = selected;
        if (ready()) {
            if (held) stepGlide(ns);
            const double elapsed = std::clamp(static_cast<double>(ns) - lastFrame, 0.0, 50e6);
            settle(x, settleX, elapsed);
            settle(y, settleY, elapsed);
            reportWindow(ns);
        }
        lastFrame = ns;
        if (oldX != x || oldY != y || oldRow != selected) resetName();
        return std::exchange(dirty, false) || oldX != x || oldY != y || oldRow != selected || oldMinute != minute;
    }

    void drawCell(const Canvas& canvas, const Cell& cell, float left, float right, float top, float bottom,
                  bool selection, bool movingEdge) const {
        const auto& s = data.look;
        const float w = right - left;
        const float h = bottom - top;
        if (w <= 0 || h <= 0) return;
        const double now = data.clockMinute.value_or(data.now + data.origin);
        const bool clocked = cell.clock && data.clockMinute;
        const bool airing = (clocked || cell.airing) && now >= cell.start && now < cell.end;
        const bool replay = clocked ? cell.end <= now && now < cell.clock->replayUntil : cell.replay;
        canvas.round(left, top, w, h, s.radius, selection ? s.selected : airing ? s.live : s.cell);
        if (airing) {
            const float elapsed = std::clamp(timeX(now - data.origin), left, right) - left;
            if (elapsed > 0) {
                canvas.clip(left, top, elapsed, h);
                canvas.round(left, top, w, h, s.radius, s.fill);
                canvas.rect(left + 2, bottom - 2, w - 4, 2, s.accent);
                canvas.pop();
            }
        }
        auto tone = cell.tone;
        if (clocked && now >= cell.end && !replay) tone = (tone & 0xffffff00) | ((tone & 255) * 5 / 9);
        if (tone & 255) canvas.round(left, top + 10, 3, h - 20, 2, tone);
        const float middle = (top + bottom) / 2;
        const std::string* detailText = &cell.detail;
        if (clocked && airing && cell.clock->details && !data.minutesLeft.empty()) {
            const int minutes = static_cast<int>(std::ceil(std::min(cell.end - now, 1440.0)));
            auto [label, added] = data.remainingLabels.try_emplace(minutes);
            if (added) {
                label->second = substitute(data.minutesLeft, "{minutes}", localizedDigits(minutes, data.digits));
            }
            if (!label->second.empty()) detailText = &label->second;
        }
        const bool compact = w < 64;
        const float inset = compact ? 5 : 12;
        const float minimum = 2.25f * s.titleSize;
        const bool detail = !detailText->empty() && !compact;
        const float titleY = middle - (detail ? 12 : 0);
        canvas.clip(left, top, w, h);
        float labelX = left + inset;
        if (!compact && !cell.title.empty() && replay && w - 2 * inset - 17 >= minimum) {
            drawReplay(canvas, labelX + 5, titleY);
            labelX += 17;
        }
        if (!compact && !cell.title.empty() && !cell.recording.empty() && (!clocked || now < cell.end) && right - labelX - inset - 13 >= minimum) {
            const bool conflict = cell.recording == "conflict";
            const float radius = s.small ? 3.5f : 4.f;
            canvas.round(labelX, titleY - radius, radius * 2, radius * 2, radius,
                         conflict ? s.secondary : s.nowLine, conflict ? 1.5f : 0);
            labelX += 13;
        }
        // The current clip still follows every frame. Reuse text shaping for
        // nearby widths while a partially visible cell slides past an edge.
        const float labelRight = movingEdge ? left + 8 * std::floor(w / 8) : right;
        if (labelRight - labelX - inset >= minimum) canvas.text(labelX, titleY, labelRight - labelX - inset, s.titleSize,
                    airing ? s.liveInk : s.programmeInk, s.titleFont, cell.title, 600);
        if (detail) canvas.text(left + 12, middle + 12, labelRight - left - 22, s.detailSize, s.detailInk, s.font, *detailText);
        canvas.pop();
        if (selection) canvas.round(left, top, w, h, s.radius, s.accent, 2);
    }

    void drawReplay(const Canvas& canvas, float x, float y) const {
        static constexpr float arc[][2] = {
            {-3, -3}, {0, -4}, {3, -3}, {4, 0}, {3, 3}, {0, 4}, {-3, 3}, {-4, 0},
        };
        const RGBA accent = data.look.accent;
        for (size_t i = 1; i < std::size(arc); ++i) {
            canvas.line(x + arc[i - 1][0], y + arc[i - 1][1], x + arc[i][0], y + arc[i][1], accent, 1.5f);
        }
        canvas.line(x - 4, y, x - 6.5f, y + 2, accent, 1.5f);
        canvas.line(x - 4, y, x - 1.5f, y + 2, accent, 1.5f);
    }

    void drawTimeline(const Canvas& canvas, const Row* row, float rowY, bool selection, double from, double to) const {
        const auto& s = data.look;
        const float left = rail();
        const float top = rowY + 5, bottom = rowY + data.row - 6;
        if (bottom <= top) return;
        const bool pending = !row || !covers(row->coverage, from, to);
        size_t first = row ? row->firstEndingAfter(from) : 0;
        bool hasCells = false;
        if (row) {
            for (size_t i = first; i < row->cells.size() && row->cells[i].start < to; ++i) {
                if (row->cells[i].end > from) { hasCells = true; break; }
            }
        }
        if (pending) canvas.round(left + 6, top, width - left - 12, bottom - top, s.radius, s.cell);
        if (!pending && !hasCells) {
            canvas.round(left + 6, top, width - left - 12, bottom - top, s.radius,
                         selection ? s.accent : s.edge, selection ? 2 : 1);
            const bool unavailable = covers(row->unavailable, from, to);
            const float labelX = left + 22;
            const float mid = (top + bottom) / 2;
            const float w = width - labelX - 10;
            const float emptyWidth = unavailable ? 0 : std::min(static_cast<float>(data.emptyLabel.size()) * 8, w / 2);
            if (emptyWidth > 0) {
                canvas.text(labelX, mid, emptyWidth, 16, s.secondary, s.medium, data.emptyLabel);
                if (!data.watch.empty()) canvas.round(labelX + emptyWidth + 6, mid - 1, 2, 2, 1, s.secondary);
            }
            const float watchOffset = emptyWidth > 0 ? emptyWidth + 14 : 0;
            canvas.text(labelX + watchOffset, mid, w - watchOffset, 16, s.ink, s.medium, data.watch, 620);
        }
        const Cell* active = selection && row ? row->at(data.origin + minute) : nullptr;
        bool outlinedCell = false;
        if (row) {
            for (size_t i = first; i < row->cells.size(); ++i) {
                const auto& cell = row->cells[i];
                if (cell.start >= to) break;
                if (cell.end <= from) continue;
                const float start = timeX(cell.start - data.origin);
                const float cellLeft = std::max(left, start + 2);
                const float end = std::max(start + 4, timeX(cell.end - data.origin) - 2);
                const float cellRight = std::min(width, end);
                if (cellRight <= cellLeft) continue;
                const bool isActive = &cell == active;
                const bool movingEdge = (settleX || (held && horizontal(held->key))) && (start + 2 < left || end > width);
                drawCell(canvas, cell, cellLeft, cellRight, top, bottom, isActive, movingEdge);
                outlinedCell |= isActive;
            }
        }
        if (selection && !outlinedCell && (pending || hasCells)) {
            const float cursor = std::clamp(timeX(minute) - 12, left, std::max(left, width - 24));
            canvas.round(cursor, top, std::min(24.f, width - cursor), bottom - top, s.radius, s.accent, 2);
        }
        canvas.rect(left, rowY + data.row - 1, width - left, 1, s.separator);
    }

    static constexpr float nameLine = 18;

    float nameWidth() const {
        return rail() - 154;
    }

    float nameTop(float rowY) const {
        return rowY + data.row / 2 - 30;
    }

    TextStyle nameStyle() const {
        return {18 * density, data.look.ink, data.look.bold, TextAlign::Left, 680};
    }

    std::optional<NameCaption> nameCaption() const {
        if (!ready() || !focused || data.look.small || !data.nameMotion) return {};
        const auto& channel = channels[selected];
        const float width = nameWidth();
        const float top = nameTop(static_cast<float>(ruler() + selected * static_cast<double>(data.row) - y));
        if (channel.name.empty() || width < 1 || top < ruler() || top + nameLine * 2 > height) return {};
        const auto& look = data.look;
        return NameCaption{140 * density, top * density, width * density, nameLine * 2 * density,
                           nameLine * density, over(look.railOn, over(look.rail, look.background)), nameStyle(), channel.name};
    }

    void drawRail(const Canvas& canvas, const Channel& channel, const Row* row, float rowY, bool selection) const {
        const auto& s = data.look;
        const float mid = rowY + data.row / 2;
        if (selection) canvas.rect(0, rowY, rail(), data.row, s.railOn);
        canvas.rect(0, rowY + data.row - 1, rail(), 1, s.separator);
        const float tileWidth = std::min(rail(), s.small ? 64.f : 58.f);
        const float tileHeight = std::min(data.row, s.small ? 40.f : 36.f);
        const float tileLeft = s.small ? (rail() - tileWidth) / 2 : 70;
        const float tileTop = mid - tileHeight / 2;
        canvas.round(tileLeft, tileTop, tileWidth, tileHeight, s.logoRadius, s.logo);
        canvas.round(tileLeft, tileTop, tileWidth, tileHeight, s.logoRadius, s.separator, 1);
        const auto& logo = row && row->logo ? *row->logo : channel.logo;
        if (logo.empty()) {
            canvas.text(tileLeft, mid, tileWidth, 18, s.ink, s.bold, channel.monogram, 680, TextAlign::Center);
        } else if (tileWidth > 12 && tileHeight > 12) {
            canvas.sink.image((tileLeft + 6) * density, (tileTop + 6) * density, (tileWidth - 12) * density,
                              (tileHeight - 12) * density, s.logoRadius * density, logo);
        }
        const auto* status = failureFor(channel);
        if (status) {
            const float x = tileLeft + status->inset, y = tileTop + status->inset;
            const float size = std::max(status->minSize, tileHeight * status->tileFraction);
            canvas.round(x, y, size, size, size / 2, status->fill);
            canvas.round(x + 0.5f, y + 0.5f, size - 1, size - 1, size / 2, status->ink, 1);
            canvas.text(x, y + size / 2, size, size * 0.75f, status->ink, {}, status->sign, 800, TextAlign::Center);
        }
        const bool favourite = row ? row->favourite.value_or(channel.favourite) : channel.favourite;
        if (favourite) {
            canvas.text(tileLeft + tileWidth - 16, tileTop + 8, 14, 14, s.accent,
                        {}, "★", 600, TextAlign::Center);
        }
        if (s.small) {
            canvas.text(tileLeft, tileTop + tileHeight - 8, tileWidth - 3, 12, s.secondary,
                        s.font, channel.number, 400, TextAlign::Right);
            return;
        }
        canvas.text(16, mid, 42, 18, s.secondary, s.medium, channel.number, 620, TextAlign::Right);
        if (const auto width = nameWidth(); width > 0 && !channel.name.empty()) {
            canvas.sink.textBlock(140 * density, nameTop(rowY) * density, width * density,
                                  nameLine * 2 * density, nameStyle(), channel.name, 2, nameLine * density);
        }
        if (status) {
            canvas.text(140, mid + 13, nameWidth(), 15, selection ? status->railOnInk : status->railInk, s.font, status->label);
            return;
        }
        auto progress = row ? row->progress : std::optional<float>{};
        if (row && data.clockMinute) {
            if (const auto* airing = row->at(*data.clockMinute)) {
                progress = static_cast<float>((*data.clockMinute - airing->start) / (airing->end - airing->start));
            }
        }
        if (progress) {
            const float barWidth = rail() - 154;
            canvas.round(140, mid + 7, barWidth, 2, 1, s.track);
            canvas.round(140, mid + 7, barWidth * *progress, 2, 1, s.accent);
        } else {
            const std::string_view group = row && !row->group.empty() ? row->group : channel.group;
            canvas.text(140, mid + 13, rail() - 154, 15, s.secondary, s.font, group);
        }
    }

    void draw(DrawSink& sink) const {
        Canvas canvas{sink, density};
        const auto& s = data.look;
        canvas.clip(0, 0, width, height);
        canvas.rect(0, 0, width, height, over(s.surface, s.background));
        if (ready()) drawGrid(canvas);
        canvas.pop();
    }

    void drawGrid(const Canvas& canvas) const {
        const auto& s = data.look;
        const double from = x / data.scale, to = (x + timeline()) / data.scale;
        const auto first = std::min(channels.size(), static_cast<size_t>(std::floor(y / data.row)));
        const auto last = std::min(channels.size(), static_cast<size_t>(std::ceil((y + body()) / data.row)));
        const auto tickStart = std::lower_bound(data.ticks.begin(), data.ticks.end(), from,
            [](const Tick& tick, double value) { return tick.minute < value; });
        const auto tickEnd = std::lower_bound(tickStart, data.ticks.end(), to,
            [](const Tick& tick, double value) { return tick.minute < value; });

        const float nowX = timeX(data.now);
        const bool nowVisible = data.now >= 0 && nowX >= rail() && nowX <= width;
        const float pillWidth = std::min(static_cast<float>(timeline()), data.nowLabel.size() * 8.f + 16.f);
        const float pillX = std::clamp(nowX - pillWidth / 2, rail(), std::max(rail(), width - pillWidth));

        canvas.clip(rail(), ruler(), static_cast<float>(timeline()), static_cast<float>(body()));
        for (auto tick = tickStart; tick != tickEnd; ++tick) {
            canvas.rect(timeX(tick->minute), ruler(), 1, static_cast<float>(body()), tick->hour ? s.hourLine : s.halfLine);
        }
        for (size_t i = first; i < last; ++i) {
            drawTimeline(canvas, rowFor(channels[i]), static_cast<float>(ruler() + i * static_cast<double>(data.row) - y),
                         focused && i == selected, from + data.origin, std::min(to, data.minutes) + data.origin);
        }
        if (nowVisible) canvas.rect(nowX, ruler(), 1, static_cast<float>(body()), s.nowLine);
        canvas.pop();

        canvas.rect(0, 0, width, ruler(), over(s.ruler, s.background));
        canvas.rect(0, 0, rail(), height, over(s.rail, s.background));
        canvas.clip(0, ruler(), rail(), static_cast<float>(body()));
        for (size_t i = first; i < last; ++i) {
            drawRail(canvas, channels[i], rowFor(channels[i]), static_cast<float>(ruler() + i * static_cast<double>(data.row) - y),
                     i == selected);
        }
        canvas.pop();

        canvas.clip(rail(), 0, static_cast<float>(timeline()), ruler());
        for (auto tick = tickStart; tick != tickEnd; ++tick) {
            const float at = timeX(tick->minute);
            const float mark = tick->hour ? 10 : 6;
            canvas.rect(at, ruler() - mark, 1, mark, tick->hour ? s.edgeStrong : s.edge);
            const float start = at + 10;
            float room = width - start;
            if (nowVisible && !data.nowLabel.empty() && start < pillX + pillWidth) room = pillX - start - 4;
            const bool full = room >= 82;
            if (full || room >= 52) {
                canvas.text(start, ruler() / 2, full ? 82 : room, 16, tick->hour ? s.ink : s.secondary,
                            tick->hour ? s.bold : s.font, full ? tick->label : tick->shortLabel, tick->hour ? 680 : 400);
            }
        }
        if (nowVisible && !data.nowLabel.empty()) {
            const float top = ruler() - 30;
            canvas.round(pillX, top, pillWidth, 23, 12, s.nowPill);
            canvas.text(pillX + 4, top + 11.5f, pillWidth - 8, 15, s.nowInk, s.bold,
                        data.nowLabel, 680, TextAlign::Center);
        }
        canvas.pop();
        const float dayX = s.small ? 12.f : 20.f;
        const auto* day = viewportDay();
        const auto& label = day ? (s.small && !day->shortLabel.empty() ? day->shortLabel : day->label) : data.dayLabel;
        canvas.text(dayX, ruler() / 2, rail() - dayX * 2, 16, s.secondary, s.bold, label, 680);
        canvas.rect(0, ruler() - 1, width, 1, s.edge);
        if (rail() > 0) canvas.rect(rail() - 1, 0, 1, height, s.edge);
    }
};

GuideEngine::GuideEngine() noexcept : state(new (std::nothrow) State) {}
GuideEngine::~GuideEngine() = default;

void GuideEngine::setData(std::string_view json) noexcept {
    if (auto packet = decodeData(json)) applyData(*packet);
}

std::shared_ptr<GuideEngine::DataPacket> GuideEngine::decodeData(std::string_view json) noexcept {
    try {
        auto raw = JsonReader(json).parse();
        if (raw.kind != Json::Kind::Object || raw.get("minutes").kind != Json::Kind::Number) return {};
        auto packet = std::make_shared<DataPacket>();
        packet->data = dataFrom(raw);
        packet->raw = std::move(raw);
        for (const auto& drawing : packet->raw.get("drawings").array) {
            packet->drawings.emplace(drawing.get("channelId").string, &drawing);
        }
        static const Json missing;
        const auto& format = packet->raw.get("format");
        packet->data.clockFormat = format;
        packet->data.digits = format.get("digits").array;
        for (const auto& row : packet->raw.get("rows").array) {
            const auto drawing = packet->drawings.find(row.get("id").string);
            packet->cells.push_back(readCells(row, drawing == packet->drawings.end() ? missing : *drawing->second,
                format, packet->data));
        }
        return packet;
    } catch (...) { return {}; }
}

void GuideEngine::setWallTime(int64_t epochMilliseconds) noexcept {
    if (!state || !state->hasData) return;
    auto& s = *state;
    auto& data = s.data;
    if (data.clockFormat.kind != Json::Kind::Object) return;
    const auto minute = std::floor(epochMilliseconds / millisecondsPerMinute);
    if (data.clockMinute == minute && !data.nowLabel.empty()) return;
    try {
        auto label = localTime(epochMilliseconds, data.clockFormat);
        if (label.empty()) return;
        data.clockMinute = minute;
        const double relative = minute - data.origin;
        data.now = relative >= 0 && relative < data.minutes ? relative : -1;
        data.nowLabel = std::move(label);
        s.dirty = true;
    } catch (...) {}
}

std::optional<GuideEngine::Delivery> GuideEngine::applyData(DataPacket& packet) noexcept {
    if (!state) return {};
    const auto readSerial = [](const Json& value) {
        const double number = value.numeric(-1);
        return number >= 0 && number <= std::numeric_limits<int>::max() && std::trunc(number) == number
            ? static_cast<int>(number) : -1;
    };
    const auto& raw = packet.raw;
    const int delivery = std::max(0, readSerial(raw.get("delivery")));
    const auto& delta = raw.get("rowDelta");
    const auto& keep = delta.get("keep");
    const int base = delta.kind == Json::Kind::Null ? 0 : readSerial(delta.get("base"));
    auto& s = *state;
    if (delivery > 0 && delivery <= s.latestDelivery) return {};
    if (delta.kind != Json::Kind::Null && (delivery == 0 || base < 0 || base > s.latestDelivery ||
        keep.kind != Json::Kind::Object || (base == 0 && !keep.object.empty()))) return Delivery{delivery, true};
    for (const auto& [id, revision] : keep.object) {
        const auto stored = s.rows.find(id);
        if (stored == s.rows.end() || stored->second.revision <= 0 || stored->second.revision != readSerial(revision)) {
            return Delivery{delivery, true};
        }
    }
    try {
        auto next = std::move(packet.data);
        const auto oldCaption = s.nameRest ? s.nameCaption() : std::nullopt;
        const auto oldX = s.x, oldY = s.y;
        const auto oldSelection = s.selected;
        const bool fontChanged = s.data.look.bold != next.look.bold;
        const std::string oldLabel(s.label()), oldFailure(s.failureLabel());
        const bool wasPositioned = s.positioned;
        bool edgeArrived = false;
        if (s.hasData) {
            const double delta = (s.data.startsAt - next.startsAt) / millisecondsPerMinute;
            s.minute += delta;
            if (s.held) s.held->minute += delta;
            if (s.requestedMinute) *s.requestedMinute += delta;
            s.x = (s.x / s.data.scale + delta) * next.scale;
            s.y = s.y / s.data.row * next.row;
            if (s.settleX) *s.settleX = (*s.settleX / s.data.scale + delta) * next.scale;
            if (s.settleY) *s.settleY = *s.settleY / s.data.row * next.row;
        }
        s.data = std::move(next);
        s.hasData = true;
        if (base == 0) for (auto& entry : s.rows) entry.second.revision = 0;
        static const Json missing;
        std::vector<Channel> fallback;
        const auto& rows = raw.get("rows").array;
        for (size_t index = 0; index < rows.size(); ++index) {
            const auto& row = rows[index];
            const auto& id = row.get("id").string;
            if (id.empty()) continue;
            const auto drawing = packet.drawings.find(id);
            auto& stored = s.rows[id];
            updateRow(stored, row, drawing == packet.drawings.end() ? missing : *drawing->second, s.data,
                std::move(packet.cells[index]));
            stored.revision = delivery;
            if (!s.hasChannels) fallback.push_back(channelFrom(row));
        }
        if (!s.hasChannels && !fallback.empty()) s.setLineup(std::move(fallback));
        else s.layout();
        if (delivery > 0 && s.rows.size() > 256) {
            auto removeOutsideWindow = [&](bool keepNearby) {
                for (auto it = s.rows.begin(); it != s.rows.end() && s.rows.size() > 256;) {
                    if (it->second.revision == delivery || keep.object.count(it->first)) { ++it; continue; }
                    const auto row = s.index.find(it->first);
                    if (keepNearby && row != s.index.end() && row->second + 96 >= s.selected && row->second <= s.selected + 96) {
                        ++it;
                        continue;
                    }
                    it = s.rows.erase(it);
                }
            };
            removeOutsideWindow(true);
            removeOutsideWindow(false);
        }
        if (s.requestedMinute && s.available(*s.requestedMinute) && s.ready()) {
            if (!s.held) {
                s.minute = s.boundedMinute(*s.requestedMinute);
                s.followTime();
                s.windowAtRest = true;
                edgeArrived = true;
            }
            s.requestedMinute.reset();
        }
        if (edgeArrived || (!wasPositioned && s.positioned) || (s.focused && (oldLabel != s.label() || oldFailure != s.failureLabel()))) s.programme(false);
        if (s.nameRest) {
            const auto caption = s.nameCaption();
            if (oldX != s.x || oldY != s.y || oldSelection != s.selected || fontChanged ||
                !oldCaption || !caption || oldCaption->x != caption->x || oldCaption->y != caption->y ||
                oldCaption->width != caption->width || oldCaption->height != caption->height ||
                oldCaption->background != caption->background || oldCaption->style.rgba != caption->style.rgba) {
                s.resetName();
            }
        }
        s.latestDelivery = delivery;
        if (delivery > 0) return Delivery{delivery, false};
    } catch (...) {
        // Invalid bridge payloads must never propagate into a host callback.
        if (delivery > 0) return Delivery{delivery, true};
    }
    return {};
}

void GuideEngine::setChannels(std::string_view json) noexcept {
    if (!state) return;
    try {
        std::vector<Channel> channels;
        const auto append = [&](const Json& row) {
            if (!row.get("id").string.empty()) channels.push_back(channelFrom(row));
        };
        JsonReader reader(json);
        if (!reader.visitArray(append)) {
            const auto raw = reader.parse();
            const auto& lineup = raw.get("channels");
            if (lineup.kind != Json::Kind::Array) return;
            channels.reserve(lineup.array.size());
            for (const auto& row : lineup.array) append(row);
        }
        state->publishLineup(std::move(channels));
    } catch (...) {}
}

void GuideEngine::stageChannels(std::string_view version, std::string_view json, bool first, bool last) noexcept {
    if (!state || version.empty()) return;
    auto& s = *state;
    try {
        if (first) {
            s.stagedChannels.clear();
            s.stagedVersion = version;
        }
        if (s.stagedVersion != version) return;
        const auto append = [&](const Json& row) {
            if (!row.get("id").string.empty()) s.stagedChannels.push_back(channelFrom(row));
        };
        if (!JsonReader(json).visitArray(append)) {
            s.stagedChannels.clear();
            s.stagedVersion.clear();
            return;
        }
        if (last) {
            s.stagedVersion.clear();
            s.publishLineup(std::exchange(s.stagedChannels, {}));
        }
    } catch (...) {
        s.stagedChannels.clear();
        s.stagedVersion.clear();
    }
}

void GuideEngine::setCommand(std::string_view json) noexcept {
    if (!state) return;
    try {
        const Json raw = JsonReader(json).parse();
        const auto serial = raw.get("serial").numeric(-std::numeric_limits<double>::infinity());
        if (serial <= state->serial) return;
        state->serial = serial;
        if (raw.get("retainPosition").flag() && state->positioned) {
            // The host can restore physical focus before the retained route
            // asks for it. Publish the existing cursor so JS can own Back again.
            if (raw.get("restoreSelection").flag()) {
                const auto found = state->index.find(raw.get("channel").string);
                if (found != state->index.end()) state->selected = found->second;
                const double delta = (raw.get("startsAt").numeric(state->data.startsAt) - state->data.startsAt) / millisecondsPerMinute;
                state->minute = state->boundedMinute(raw.get("minute").numeric() + delta);
                state->resetName();
                state->dirty = true;
            }
            if (raw.get("focus").flag()) reportFocusedProgramme();
            return;
        }
        const auto& left = raw.get("left");
        state->command = Command{raw.get("channel").string, raw.get("minute").numeric(),
            raw.get("startsAt").numeric(std::numeric_limits<double>::quiet_NaN()),
            left.kind == Json::Kind::Number ? std::optional<double>(left.number) : std::nullopt,
            raw.get("retainPosition").flag()};
        state->stopMotion();
        state->resetName();
        state->requestedMinute.reset();
        state->windowAtRest = true;
        state->layout();
        state->programme(false);
    } catch (...) {}
}

void GuideEngine::setSize(float w, float h, float density) noexcept {
    if (!state || !std::isfinite(w) || !std::isfinite(h) || !std::isfinite(density) || density <= 0) return;
    try {
        const bool wasReady = state->ready();
        state->resetName();
        state->density = density;
        state->width = std::clamp(w / density, 0.f, 100000.f);
        state->height = std::clamp(h / density, 0.f, 100000.f);
        state->windowAtRest = true;
        state->layout();
        if (!wasReady) state->programme(false);
    } catch (...) {}
}

bool GuideEngine::key(Key key, bool down, int64_t ns) noexcept {
    if (!state || !state->focused || key == Key::Back || key == Key::Menu) return false;
    auto& s = *state;
    if (!s.ready()) return true;
    s.resetName();
    try {
        if (key == Key::Select) {
            const bool firstPress = down && !s.selectDown;
            s.selectDown = down;
            if (firstPress) s.programme(true);
            return true;
        }
        if (key == Key::Up && s.upExitDown) {
            if (!down) s.upExitDown = false;
            return true;
        }
        if (down) {
            if (s.held && s.held->key == key) return true;
            if (key == Key::Up && s.selected == 0) {
                s.stopMotion();
                s.upExitDown = true;
                s.exit(true);
            } else {
                s.start(key, ns);
            }
        } else if (s.held && s.held->key == key) {
            const auto glide = *s.held;
            s.held.reset();
            if (static_cast<double>(ns) - glide.started < tapNs) s.tap(glide);
            s.windowAtRest = true;
            s.dirty = true;
            s.programme(false);
        }
    } catch (...) {}
    return true;
}

void GuideEngine::focus(bool focused) noexcept {
    if (!state || state->focused == focused) return;
    auto& s = *state;
    try {
        if (!focused && s.held) {
            s.stopMotion();
            s.windowAtRest = true;
            s.programme(false);
        }
        s.focused = focused;
        s.resetName();
        s.dirty = true;
        if (focused) s.programme(false);
        else {
            s.selectDown = false;
            s.stopMotion();
            s.exit(false);
        }
    } catch (...) {}
}

void GuideEngine::reportFocusedProgramme() noexcept {
    if (!state || !state->focused || !state->positioned) return;
    try { state->programme(false); } catch (...) {}
}

bool GuideEngine::advance(int64_t ns) noexcept {
    return state && state->advance(ns);
}

GuideEngine::NamePhase GuideEngine::advanceName(int64_t ns) noexcept {
    if (!state) return NamePhase::Idle;
    auto& s = *state;
    if (!s.ready() || !s.positioned || !s.focused || !s.data.nameMotion || s.data.look.small ||
        s.held || s.settleX || s.settleY || s.selectDown || s.upExitDown) {
        s.resetName();
        return NamePhase::Idle;
    }
    if (s.nameChecked) return NamePhase::Resting;
    if (!s.nameRest) s.nameRest = ns;
    if (ns - *s.nameRest < 1000000000) return NamePhase::Waiting;
    s.nameChecked = true;
    return NamePhase::Start;
}

std::optional<GuideEngine::NameCaption> GuideEngine::nameCaption() const noexcept {
    return state ? state->nameCaption() : std::nullopt;
}

void GuideEngine::resetNameMotion() noexcept {
    if (state) state->resetName();
}

void GuideEngine::restName(int64_t ns) noexcept {
    if (!state || !state->nameChecked) return;
    // advanceName waits one second itself: three in all (GUIDE_NAME_AGAIN).
    state->nameRest = ns + 2000000000;
    state->nameChecked = false;
}

void GuideEngine::draw(DrawSink& sink) noexcept {
    if (!state) return;
    try { state->draw(sink); } catch (...) {}
}

std::vector<Event> GuideEngine::takeEvents() noexcept {
    if (!state) return {};
    auto& s = *state;
    try {
        if (s.pendingWindow) {
            const auto& window = *s.pendingWindow;
            Event event{};
            event.type = Event::Type::Window;
            event.first = window.first;
            event.last = window.last;
            event.from = window.from;
            event.to = window.to;
            event.requestedMinute = window.requested;
            event.timeDirection = window.timeDirection;
            event.day = window.day;
            s.events.push_back(std::move(event));
            s.pendingWindow.reset();
        }
    } catch (...) {}
    if (s.events.empty()) return {};
    return std::exchange(s.events, {});
}

std::string_view GuideEngine::channelId() const noexcept {
    if (!state || state->selected >= state->channels.size()) return {};
    return state->channels[state->selected].id;
}

double GuideEngine::selectedMinute() const noexcept {
    return state ? state->minute : 0;
}

std::string_view GuideEngine::accessibilityLabel() const noexcept {
    return state ? state->label() : std::string_view{};
}

std::string GuideEngine::accessibilityDescription() const {
    if (!state) return {};
    const auto* cell = state->selectedCell();
    std::string label(state->label());
    if (cell && cell->clock) {
        label = state->channels[state->selected].name + ", " + cell->clock->name;
        const auto& time = cell->detail.empty() ? cell->clock->startLabel : cell->detail;
        if (!time.empty()) label += ", " + time;
    }
    const auto failure = state->failureLabel();
    if (!failure.empty()) label.append(", ").append(failure);
    return label;
}

} // namespace vela::guide
