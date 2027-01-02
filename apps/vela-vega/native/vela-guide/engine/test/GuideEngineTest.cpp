#include "../GuideEngine.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <limits>
#include <new>
#include <sstream>

using namespace vela::guide;

namespace {

size_t allocations = 0;
bool countAllocations = false;

void* allocate(size_t size) {
    if (countAllocations) ++allocations;
    if (void* memory = std::malloc(size == 0 ? 1 : size)) return memory;
    throw std::bad_alloc();
}

} // namespace

void* operator new(size_t size) { return allocate(size); }
void* operator new[](size_t size) { return allocate(size); }
void operator delete(void* memory) noexcept { std::free(memory); }
void operator delete[](void* memory) noexcept { std::free(memory); }
void operator delete(void* memory, size_t) noexcept { std::free(memory); }
void operator delete[](void* memory, size_t) noexcept { std::free(memory); }

namespace {

#define CHECK(condition) do { \
    if (!(condition)) { \
        std::fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #condition); \
        std::exit(1); \
    } \
} while (false)

constexpr int64_t second = 1000000000;
constexpr int64_t frameNs = second / 60;
constexpr RGBA fixtureAccent = 0xdcb998ff;
constexpr RGBA fixtureNow = 0xe8513fff;
constexpr RGBA testTick = 0x112233ff;

struct Probe : DrawSink {
    int depth = 0;
    int calls = 0;
    int cells = 0;
    int favs = 0;
    int conflicts = 0;
    int recordings = 0;
    int replayLines = 0;
    int nowLines = 0;
    int nowLabels = 0;
    int rails = 0;
    int selectedOutlines = 0;
    bool railProgress = false;
    RGBA failureInk = 0;
    int failureSigns = 0;
    bool emptyLabel = false;
    float firstTick = std::numeric_limits<float>::infinity();
    float firstRail = std::numeric_limits<float>::infinity();
    std::array<float, 32> rowY{};
    size_t rowCount = 0;
    std::string_view airingTitle;
    std::string_view lastImage;
    std::string_view minutesLeft;
    std::string_view dayLabel;

    void rect(float x, float, float w, float h, RGBA colour) override {
        ++calls;
        if (colour == testTick && w == 1 && h > 100) firstTick = std::min(firstTick, x);
        if (colour == fixtureNow && w == 1 && h > 100) ++nowLines;
    }
    void roundRect(float x, float, float w, float h, float, RGBA colour, float stroke) override {
        ++calls;
        if (colour == fixtureAccent && h == 2 && w > 0 && x == 140) railProgress = true;
        if (colour == fixtureAccent && stroke == 2) ++selectedOutlines;
        if (w == 8 && h == 8 && stroke == 1.5f) ++conflicts;
        if (w == 8 && h == 8 && stroke == 0 && colour == fixtureNow) ++recordings;
    }
    void line(float, float, float, float, RGBA colour, float) override {
        ++calls;
        if (colour == fixtureAccent) ++replayLines;
    }
    void text(float x, float y, float, TextStyle style, std::string_view value) override {
        ++calls;
        if (value == "Listing") {
            ++cells;
            // Every test row uses one font and title baseline.
            const auto end = rowY.begin() + rowCount;
            if (std::find(rowY.begin(), end, y) == end) {
                CHECK(rowCount < rowY.size());
                rowY[rowCount++] = y;
            }
        }
        if (value == "★") ++favs;
        if (value == "!") ++failureSigns;
        if (x == 140 && value == "Failed recently") failureInk = style.rgba;
        if (value == "10:20 AM") ++nowLabels;
        if (value == "TODAY" || value == "TUESDAY, JUNE 16" || value == "TOMORROW") dayLabel = value;
        if (value == "No listings") emptyLabel = true;
        if (value == "Scale 00001 · 10:00") airingTitle = value;
        if (value.find(" min left") != std::string_view::npos) minutesLeft = value;
        if (value == "Channel") {
            firstRail = std::min(firstRail, y);
            ++rails;
        }
    }
    void image(float, float, float, float, float, std::string_view image) override { lastImage = image; ++calls; }
    void pushClip(float, float, float w, float h) override { CHECK(w >= 0 && h >= 0); ++depth; ++calls; }
    void popClip() override { --depth; CHECK(depth >= 0); ++calls; }
};

Probe draw(GuideEngine& engine) {
    Probe probe;
    engine.draw(probe);
    CHECK(probe.depth == 0);
    return probe;
}

std::optional<Event> eventOf(const std::vector<Event>& events, Event::Type type) {
    const auto it = std::find_if(events.begin(), events.end(), [type](const Event& event) { return event.type == type; });
    if (it == events.end()) return std::nullopt;
    return *it;
}

void replace(std::string& text, std::string_view before, std::string_view after) {
    const auto found = text.find(before);
    CHECK(found != std::string::npos);
    text.replace(found, before.size(), after);
}

// This capture uses the dense mock source, loadGuide, nativeGuideChannels and
// rowDrawing. The three lines are the actual lineup, data and command props.
void capturedPayload(const char* path) {
    std::ifstream input(path);
    std::string channels, data, command;
    CHECK(static_cast<bool>(std::getline(input, channels)));
    CHECK(static_cast<bool>(std::getline(input, data)));
    CHECK(static_cast<bool>(std::getline(input, command)));
    GuideEngine engine;
    engine.setCommand(command);
    engine.setChannels(channels);
    engine.setData(data);
    engine.setSize(960, 340, 1);
    engine.focus(true);
    CHECK(engine.advance(second));
    auto probe = draw(engine);
    CHECK(!probe.airingTitle.empty());
    CHECK(probe.favs == 2 && probe.conflicts == 2);
    CHECK(probe.nowLines == 1 && probe.nowLabels >= 1 && probe.railProgress);
    CHECK(probe.selectedOutlines == 1);
    CHECK(engine.accessibilityLabel().find("10:00") != std::string_view::npos);
    auto events = engine.takeEvents();
    auto programme = eventOf(events, Event::Type::Programme);
    CHECK(programme && programme->channel == "scale-0" && programme->focused && programme->minute == 620);
    CHECK(programme->startsAt == 1798416000000.0 && !programme->id.empty());
    auto window = eventOf(events, Event::Type::Window);
    CHECK(window && window->first == 0 && window->last == 2 && window->from == 570 && window->to == 750);

    replace(data, "\"replay\":false", "\"replay\":true");
    replace(data, "\"recording\":\"conflict\"", "\"recording\":\"recording\"");
    engine.setData(data);
    probe = draw(engine);
    CHECK(probe.replayLines == 9 && probe.recordings == 1 && probe.conflicts == 1);
    engine.setData("{\"startsAt\":");
    CHECK(!draw(engine).airingTitle.empty());

    CHECK(engine.key(Key::Select, true, second));
    CHECK(engine.key(Key::Select, true, second + 1));
    CHECK(engine.key(Key::Select, false, second + 2));
    events = engine.takeEvents();
    CHECK(events.size() == 1 && events[0].press && events[0].id == programme->id);
    CHECK(engine.key(Key::Up, true, second + 3));
    CHECK(engine.key(Key::Up, true, second + 4));
    CHECK(engine.key(Key::Up, false, second + 5));
    events = engine.takeEvents();
    CHECK(events.size() == 1 && events[0].navigation && !events[0].toolbar);
    CHECK(!engine.key(Key::Back, true, second + 6));
    CHECK(!engine.key(Key::Menu, true, second + 6));
    engine.focus(false);
    const auto exit = eventOf(engine.takeEvents(), Event::Type::Exit);
    CHECK(exit && !exit->navigation);
    CHECK(!engine.key(Key::Right, true, second + 7));
    std::puts("PASS real payload, marks, programme and exit events");
}

std::string lineup(int count) {
    std::ostringstream json;
    json << '[';
    for (int i = 0; i < count; ++i) {
        if (i) json << ',';
        json << "{\"id\":\"" << i << "\",\"name\":\"Channel\",\"number\":\"" << i << "\"}";
    }
    json << ']';
    return json.str();
}

std::string payload(int first, int count, int from, int to, int64_t start = 0, bool prepared = true,
                    int minutes = 1440, bool loaded = true, bool includeTicks = true) {
    std::ostringstream rows, drawings, tick;
    for (int i = first; i < first + count; ++i) {
        if (i != first) { rows << ','; drawings << ','; }
        rows << "{\"id\":\"" << i << "\",\"loaded\":" << (loaded ? "true" : "false")
             << ",\"listed\":" << (prepared ? "true" : "false") << ",\"cells\":[";
        drawings << "{\"channelId\":\"" << i << "\",\"originX\":" << from * 4
                 << ",\"width\":" << (to - from) * 4 << ",\"cells\":[";
        if (prepared) {
            for (int at = from; at < to; at += 30) {
                if (at != from) { rows << ','; drawings << ','; }
                std::ostringstream id;
                id << i << '-' << start / 60000 + at;
                rows << "{\"id\":\"" << id.str() << "\",\"at\":" << at << ",\"span\":30}";
                drawings << "{\"id\":\"" << id.str()
                         << "\",\"android\":{\"title\":\"Listing\",\"label\":\"" << id.str() << "\"}}";
            }
        }
        rows << "]}";
        drawings << "]}";
    }
    if (includeTicks) {
        for (int at = 0; at < minutes; at += 30) {
            if (at) tick << ',';
            tick << "{\"minute\":" << at << ",\"hour\":true,\"label\":\"Time\"}";
        }
    }
    std::ostringstream json;
    json << "{\"startsAt\":" << start << ",\"minutes\":" << minutes
         << ",\"scale\":4,\"row\":64,\"rail\":210,\"emptyLabel\":\"No listings\",\"watchLabel\":\"Watch\","
         << "\"chrome\":{\"accent\":\"#dcb998\"},"
         << "\"android\":{\"ruler\":44,\"colours\":{\"hourLine\":\"#112233\"}},"
         << "\"loadedRanges\":[{\"from\":" << from << ",\"to\":" << to << "}],\"rows\":[" << rows.str()
         << "],\"drawings\":[" << drawings.str() << "],\"ticks\":[" << tick.str() << "]}";
    return json.str();
}

void channelFailuresReplaceRailProgress() {
    GuideEngine engine;
    const auto healthy = lineup(2);
    auto failing = healthy;
    replace(failing, "\"id\":\"0\"", "\"id\":\"0\",\"failing\":\"recently\"");
    auto data = payload(0, 2, 0, 120);
    replace(data, "\"id\":\"0\"", "\"id\":\"0\",\"android\":{\"progress\":50}");
    constexpr auto failures = R"("channelFailures":{"recently":{"label":"Failed recently","sign":"!","fill":"#f2c94c","ink":"#000000","railInk":"#ffee99","railOnInk":"#976200","minSize":12,"tileFraction":0.333333,"inset":3}},)";
    data.insert(1, failures);
    engine.setSize(800, 280, 1);
    engine.setChannels(failing);
    engine.setData(data);
    engine.setCommand(R"({"serial":0,"channel":"0","minute":15,"left":0})");
    engine.advance(second);
    auto selected = draw(engine);
    CHECK(selected.failureInk == 0x976200ff && selected.failureSigns == 1 && !selected.railProgress);
    engine.setCommand(R"({"serial":1,"channel":"1","minute":15,"left":0})");
    engine.advance(2 * second);
    allocations = 0;
    countAllocations = true;
    auto unselected = draw(engine);
    countAllocations = false;
    CHECK(allocations == 0 && unselected.failureInk == 0xffee99ff && !unselected.railProgress);
    engine.setChannels(healthy);
    auto cleared = draw(engine);
    CHECK(!cleared.failureInk && cleared.failureSigns == 0 && cleared.railProgress);
}

void logosFollowThePaintRows() {
    GuideEngine engine;
    engine.setChannels(R"([{"id":"0","name":"Channel","number":"1","logo":"legacy-logo"}])");
    engine.setSize(690, 304, 1);
    const auto plain = payload(0, 1, 0, 180);
    engine.setData(plain);
    CHECK(draw(engine).lastImage == "legacy-logo");

    auto first = plain;
    replace(first, R"("id":"0","loaded")", R"("id":"0","logo":"window-logo","loaded")");
    engine.setData(first);
    CHECK(draw(engine).lastImage == "window-logo");
    engine.setData(plain);
    CHECK(draw(engine).lastImage == "window-logo");

    auto removed = plain;
    replace(removed, R"("id":"0","loaded")", R"("id":"0","logo":"","loaded")");
    engine.setData(removed);
    CHECK(draw(engine).lastImage.empty());
}

void rowDeltasKeepConfirmedRowsAndTickNatively() {
    GuideEngine engine;
    engine.setChannels(lineup(2));
    engine.setSize(690, 200, 1);
    const auto deliver = [&](std::string json, int delivery, int base, std::string_view keep, int clock) {
        const auto fields = "\"delivery\":" + std::to_string(delivery) + ",\"rowDelta\":{\"base\":" +
            std::to_string(base) + ",\"keep\":" + std::string(keep) + "},\"clockAt\":" + std::to_string(clock) +
            R"(,"androidClock":{"minutesLeft":"{minutes} min left"},"startsAt":)";
        replace(json, "\"startsAt\":", fields);
        auto packet = GuideEngine::decodeData(json);
        CHECK(packet);
        return engine.applyData(*packet);
    };
    auto full = payload(0, 2, 0, 180);
    replace(full, R"("android":{"title":"Listing","label":"0-0"})",
        R"("clock":{"name":"Night market","startLabel":"6:00 AM","details":true},"android":{"title":"Listing","label":""})");
    const auto initial = deliver(full, 1, 0, "{}", 600000);
    CHECK(initial && initial->serial == 1 && !initial->needsFull);
    CHECK(draw(engine).minutesLeft == "20 min left");
    CHECK(engine.accessibilityDescription() == "Channel, Night market, 6:00 AM");

    const auto tick = deliver(payload(0, 0, 0, 180), 3, 1, R"({"0":1,"1":1})", 1200000);
    CHECK(tick && tick->serial == 3 && !tick->needsFull);
    CHECK(draw(engine).minutesLeft == "10 min left");
    CHECK(!deliver(payload(0, 0, 0, 180), 2, 1, R"({"0":1,"1":1})", 900000));

    const auto stale = deliver(payload(0, 0, 0, 180), 4, 1, R"({"0":2,"1":1})", 1500000);
    CHECK(stale && stale->needsFull);
    CHECK(draw(engine).minutesLeft == "10 min left");
    const auto recovery = deliver(full, 5, 0, "{}", 1500000);
    CHECK(recovery && !recovery->needsFull);
    CHECK(draw(engine).minutesLeft == "5 min left");
}

void compactListingsUseViewerTimeAndNativeEpisodeText() {
    GuideEngine engine;
    engine.setChannels(lineup(1));
    engine.setSize(690, 200, 1);
    auto frame = payload(0, 1, 0, 30);
    std::string hours = "[";
    for (int h = 0; h < 24; ++h) {
        if (h) hours += ",";
        hours += "[\"" + std::to_string(h) + ":\",\"\"]";
    }
    hours += "]";
    const auto format = R"("format":{"interval":"{start}–{end}","episode":"S{season} E{episode}","offsets":[[-1440,360],[15,420]],"digits":["0","1","2","3","4","5","6","7","8","9"],"hours":)" + hours + "},\"startsAt\":";
    replace(frame, "\"startsAt\":", format);
    replace(frame, R"("id":"0-0","at":0,"span":30)", R"("id":"0-0","at":0,"span":30,"name":"Night market","facts":[0,1800000,"Lanterns",2,3,0])");
    auto packet = GuideEngine::decodeData(frame);
    CHECK(packet);
    engine.applyData(*packet);
    CHECK(engine.accessibilityDescription() == "Channel, Night market, 6:00–7:30 · S2 E3 · Lanterns");
    engine.setWallTime(14 * 60'000);
    CHECK(engine.advance(second));
    CHECK(!engine.advance(second + frameNs));
    engine.setWallTime(15 * 60'000);
    CHECK(engine.advance(second + 2 * frameNs));
    engine.setWallTime(15 * 60'000 + 500);
    CHECK(!engine.advance(second + 3 * frameNs));
}

void compactRemainingMinutesUseTheViewerDigits() {
    GuideEngine engine;
    engine.setChannels(lineup(1));
    engine.setSize(690, 200, 1);
    auto frame = payload(0, 1, 0, 30);
    std::string hours = "[";
    for (int hour = 0; hour < 24; ++hour) {
        if (hour) hours += ",";
        hours += R"(["١٢:",""])";
    }
    hours += "]";
    const std::string timing = R"("clockAt":600000,"androidClock":{"minutesLeft":"{minutes} min left"},)";
    const auto format = R"("format":{"digits":["٠","١","٢","٣","٤","٥","٦","٧","٨","٩"],)"
        R"("interval":"{start}–{end}","episode":"S{season} E{episode}","offsets":[[-1440,0]],"hours":)" +
        hours + "},";
    replace(frame, R"("startsAt":)",
        R"("delivery":1,"rowDelta":{"base":0,"keep":{}},)" + timing + format + R"("startsAt":)");
    replace(frame, R"("id":"0-0","at":0,"span":30)",
        R"("id":"0-0","at":0,"span":30,"name":"مهرجان \uD83C\uDFAC","facts":[600000,2400000,"",2,13,0])");
    engine.setData(frame);
    CHECK(engine.accessibilityDescription() == "Channel, مهرجان 🎬, ١٢:١٠–١٢:٤٠ · S٢ E١٣");
    CHECK(draw(engine).minutesLeft == "٢٠ min left");

    auto retained = payload(0, 0, 0, 30);
    replace(retained, R"("startsAt":)",
        R"("delivery":2,"rowDelta":{"base":1,"keep":{"0":1}},)" + timing + R"("startsAt":)");
    engine.setData(retained);
    CHECK(draw(engine).minutesLeft == "20 min left");
}

void refocusingRetainsTheLiveCursorAndWindow() {
    GuideEngine engine;
    engine.setChannels(lineup(40));
    engine.setSize(690, 304, 1);
    engine.setData(payload(23, 9, 0, 180));
    engine.setCommand(R"({"serial":1,"channel":"25","minute":82,"left":50})");
    engine.focus(true);
    engine.advance(second);
    engine.takeEvents();
    engine.focus(false);
    engine.takeEvents();
    engine.setCommand(R"({"serial":2,"retainPosition":true,"channel":"0","minute":1})");
    CHECK(engine.channelId() == "25" && engine.selectedMinute() == 82);
    CHECK(engine.takeEvents().empty());
    engine.focus(true);
    engine.advance(second + frameNs);
    auto events = engine.takeEvents();
    const auto selected = eventOf(events, Event::Type::Programme);
    CHECK(selected && selected->channel == "25" && selected->minute == 82);
    CHECK(!eventOf(events, Event::Type::Window));
    CHECK(draw(engine).selectedOutlines == 1);

    // Vega can return physical focus before React asks to restore the grid.
    // The fresh request must still re-establish the screen's logical focus.
    engine.setCommand(R"({"serial":3,"retainPosition":true,"focus":true,"channel":"0","minute":1})");
    events = engine.takeEvents();
    const auto retained = eventOf(events, Event::Type::Programme);
    CHECK(retained && retained->focused && retained->channel == "25" && retained->minute == 82);
    CHECK(!eventOf(events, Event::Type::Window));

    engine.reportFocusedProgramme();
    events = engine.takeEvents();
    const auto direct = eventOf(events, Event::Type::Programme);
    CHECK(direct && direct->focused && direct->channel == "25" && direct->minute == 82);
    CHECK(!eventOf(events, Event::Type::Window));
    engine.focus(false);
    engine.takeEvents();
    engine.reportFocusedProgramme();
    CHECK(engine.takeEvents().empty());
}

void stagedLineupPublishesOnlyWhenItsLastChunkArrives() {
    GuideEngine engine;
    engine.setChannels(R"([{"id":"0","name":"Old lineup"}])");
    engine.stageChannels("1", R"([{"id":"1","name":"Abandoned"}])", true, false);
    CHECK(engine.accessibilityLabel() == "Old lineup");
    engine.stageChannels("2", R"([{"id":"0","name":"New lineup"}])", true, false);
    engine.stageChannels("1", R"([{"id":"2","name":"Outdated"}])", false, true);
    CHECK(engine.accessibilityLabel() == "Old lineup");
    engine.stageChannels("2", R"([{"id":"3","name":"Later channel"}])", false, true);
    CHECK(engine.accessibilityLabel() == "New lineup");
}

void cacheAndNavigation() {
    GuideEngine engine;
    engine.setChannels(lineup(30));
    engine.setSize(690, 304, 1);
    engine.setData(payload(0, 9, 0, 180));
    engine.setCommand(R"({"serial":0,"channel":"0","minute":32,"left":0,"focus":true})");
    engine.focus(true);
    engine.advance(second);
    engine.takeEvents();
    CHECK(engine.accessibilityLabel() == "0-30");

    engine.key(Key::Down, true, second);
    engine.key(Key::Down, false, second + 50000000);
    CHECK(engine.accessibilityLabel() == "1-30");
    engine.key(Key::Right, true, second + 60000000);
    engine.key(Key::Right, false, second + 110000000);
    CHECK(engine.accessibilityLabel() == "1-60");
    engine.key(Key::Left, true, second + 120000000);
    engine.key(Key::Left, false, second + 170000000);
    CHECK(engine.accessibilityLabel() == "1-30");

    engine.setData(payload(0, 9, 0, 180, 0, false, 1440, false));
    CHECK(engine.accessibilityLabel() == "1-30" && draw(engine).cells > 0 && !draw(engine).emptyLabel);
    engine.setData(payload(0, 9, 180, 360));
    engine.setCommand(R"({"serial":1,"channel":"1","minute":225,"left":180})");
    CHECK(engine.accessibilityLabel() == "1-210");
    engine.setCommand(R"({"serial":2,"channel":"1","minute":32,"left":0})");
    CHECK(engine.accessibilityLabel() == "1-30" && !draw(engine).emptyLabel);
    engine.setData(payload(0, 9, 0, 180, 86400000, false, 1440, false));
    CHECK(!draw(engine).emptyLabel && draw(engine).cells == 0);
    engine.setData(payload(0, 9, 0, 180, 0, false, 1440, false));
    engine.setCommand(R"({"serial":3,"channel":"1","minute":32,"left":0})");
    CHECK(engine.accessibilityLabel() == "1-30" && draw(engine).cells > 0);
    engine.setCommand(R"({"serial":4,"channel":"15","minute":32,"left":0})");
    CHECK(!draw(engine).emptyLabel && draw(engine).selectedOutlines == 1);
    engine.setData(payload(13, 9, 0, 180, 0, false));
    CHECK(draw(engine).emptyLabel);

    engine.setData(payload(0, 9, 0, 180));
    engine.setCommand(R"({"serial":5,"channel":"0","minute":151,"left":30})");
    engine.key(Key::Right, true, 2 * second);
    engine.key(Key::Right, false, 2 * second + 50000000);
    engine.advance(2 * second + 50000000);
    auto edge = eventOf(engine.takeEvents(), Event::Type::Window);
    // If the view is still settling, the exact edge is reported on the trailing frame.
    for (int i = 1; !edge && i <= 30; ++i) {
        engine.advance(2 * second + 50000000 + i * frameNs);
        edge = eventOf(engine.takeEvents(), Event::Type::Window);
    }
    CHECK(edge && edge->requestedMinute && *edge->requestedMinute == 180);
    CHECK(engine.accessibilityLabel() == "0-150");
    engine.setData(payload(0, 9, 180, 360));
    CHECK(engine.accessibilityLabel() == "0-180");
    std::puts("PASS taps, cache across windows/days, unloaded and confirmed empty rows");
}

void sustainedGlides() {
    GuideEngine engine;
    engine.setChannels(lineup(20000));
    engine.setSize(690, 304, 1);
    engine.setData(payload(0, 65, 0, 600));
    engine.setCommand(R"({"serial":0,"channel":"0","minute":0,"left":0})");
    engine.focus(true);
    engine.advance(second);
    engine.takeEvents();
    auto previous = draw(engine);
    engine.key(Key::Down, true, second);
    size_t maxCalls = 0;
    size_t totalFrames = 0;
    std::chrono::steady_clock::duration frameCost{};
    auto run = [&](Key key, int64_t start, bool vertical) {
        for (int frame = 1; frame <= 300; ++frame) {
            const int64_t now = start + frame * frameNs;
            const auto before = std::chrono::steady_clock::now();
            countAllocations = true;
            // Model instances with repeats and instances with just down/up.
            if (frame % 4 == 0 && vertical) CHECK(engine.key(key, true, now));
            CHECK(engine.advance(now));
            const auto frameDraw = draw(engine);
            countAllocations = false;
            frameCost += std::chrono::steady_clock::now() - before;
            CHECK(frameDraw.rails >= 4 && frameDraw.rowCount == static_cast<size_t>(frameDraw.rails));
            if (frameDraw.emptyLabel || frameDraw.selectedOutlines != 1) {
                std::fprintf(stderr, "%s frame %d: %d outlines, empty=%d, focus=%.*s\n",
                             vertical ? "Down" : "Right", frame, frameDraw.selectedOutlines, frameDraw.emptyLabel,
                             static_cast<int>(engine.accessibilityLabel().size()), engine.accessibilityLabel().data());
            }
            CHECK(!frameDraw.emptyLabel && frameDraw.selectedOutlines == 1);
            if (vertical) CHECK(frameDraw.firstRail != previous.firstRail);
            else CHECK(std::isfinite(frameDraw.firstTick) && frameDraw.firstTick != previous.firstTick);
            previous = frameDraw;
            maxCalls = std::max(maxCalls, static_cast<size_t>(frameDraw.calls));
            ++totalFrames;
            const auto events = engine.takeEvents();
            CHECK(!eventOf(events, Event::Type::Programme));
            for (const auto& event : events) {
                CHECK(event.type == Event::Type::Window && event.last - event.first <= 12);
                CHECK(vertical ? !event.timeDirection : event.timeDirection == key);
            }
        }
    };
    run(Key::Down, second, true);
    const std::string downLanding(engine.accessibilityLabel());
    CHECK(downLanding == "46-0");
    engine.key(Key::Down, false, 6 * second);
    CHECK(engine.accessibilityLabel() == downLanding);
    const auto selection = eventOf(engine.takeEvents(), Event::Type::Programme);
    CHECK(selection && selection->channel == "46" && selection->id == downLanding);

    engine.key(Key::Right, true, 6 * second);
    run(Key::Right, 6 * second, false);
    const std::string rightLanding(engine.accessibilityLabel());
    CHECK(rightLanding == "46-390");
    engine.key(Key::Right, false, 11 * second);
    CHECK(engine.accessibilityLabel() == rightLanding);
    engine.advance(11 * second + frameNs);
    const auto stopped = eventOf(engine.takeEvents(), Event::Type::Window);
    CHECK(stopped && !stopped->timeDirection);
    CHECK(allocations == 0 && maxCalls < 400);
    std::printf("PASS 20,000 channels, 600 changing frames, no blank rows, %zu allocations, %.2f µs/frame, <=%zu sink calls/frame\n",
                allocations, std::chrono::duration<double, std::micro>(frameCost).count() / totalFrames, maxCalls);
}

void glidesWaitForListings() {
    auto prepare = [](GuideEngine& engine, int rows, int through) {
        engine.setChannels(lineup(100));
        engine.setSize(690, 304, 1);
        engine.setData(payload(0, rows, 0, through));
        engine.setCommand(R"({"serial":0,"channel":"0","minute":0,"left":0})");
        engine.focus(true);
        engine.advance(second);
        engine.takeEvents();
    };
    auto step = [](GuideEngine& engine, int first, int last, bool expectFilled = true) {
        for (int frame = first; frame <= last; ++frame) {
            engine.advance(second + frame * frameNs);
            if (expectFilled) {
                const auto picture = draw(engine);
                CHECK(picture.rowCount == static_cast<size_t>(picture.rails));
            }
        }
    };
    auto release = [](GuideEngine& engine, Key key, int frame) {
        engine.key(key, false, second + frame * frameNs);
        const auto selection = eventOf(engine.takeEvents(), Event::Type::Programme);
        CHECK(selection);
        return *selection;
    };

    GuideEngine waitingForRows;
    prepare(waitingForRows, 7, 360);
    waitingForRows.key(Key::Down, true, second);
    step(waitingForRows, 1, 29);
    waitingForRows.setData(payload(7, 55, 0, 360));
    step(waitingForRows, 30, 300);
    CHECK(std::stoi(release(waitingForRows, Key::Down, 300).channel) >= 40);

    GuideEngine waitingForTime;
    prepare(waitingForTime, 12, 180);
    waitingForTime.key(Key::Right, true, second);
    step(waitingForTime, 1, 49);
    CHECK(release(waitingForTime, Key::Right, 49).minute <= 30.01);

    GuideEngine moreTimeArrives;
    prepare(moreTimeArrives, 12, 180);
    moreTimeArrives.key(Key::Right, true, second);
    step(moreTimeArrives, 1, 24);
    moreTimeArrives.setData(payload(0, 12, 0, 600));
    step(moreTimeArrives, 25, 300);
    CHECK(release(moreTimeArrives, Key::Right, 300).minute >= 360);

    GuideEngine partiallyReady;
    prepare(partiallyReady, 12, 180);
    partiallyReady.key(Key::Right, true, second);
    step(partiallyReady, 1, 24);
    partiallyReady.setData(payload(0, 12, 0, 600, 0, true, 1440, false));
    step(partiallyReady, 25, 57);
    CHECK(partiallyReady.accessibilityLabel() == "0-60");
    step(partiallyReady, 58, 300);
    CHECK(release(partiallyReady, Key::Right, 300).minute >= 360);

    GuideEngine deadServer;
    prepare(deadServer, 7, 360);
    deadServer.key(Key::Down, true, second);
    step(deadServer, 1, 32);
    step(deadServer, 33, 105, false);
    CHECK(std::stoi(release(deadServer, Key::Down, 105).channel) > 7);
    std::puts("PASS loaded edges keep held movement in filled rows and time; progress resumes and unavailable transport releases after 600 ms");
}

void lineupUpdatesAreAtomic() {
    GuideEngine engine;
    engine.setSize(490, 172, 1);
    engine.setData(payload(0, 7, 0, 120));
    engine.setChannels(R"({"channels":[{"id":"wrapped","name":"Wrapped channel"}]})");
    CHECK(engine.accessibilityLabel() == "Wrapped channel");
    engine.setChannels(R"([{"id":"partial","name":"Partial channel"},)");
    CHECK(engine.accessibilityLabel() == "Wrapped channel");
    engine.setChannels(R"([{"id":"valid","name":"Valid channel"}])");
    CHECK(engine.accessibilityLabel() == "Valid channel");
    std::puts("PASS streamed and wrapped lineups, malformed updates retain the previous lineup");
}

void bounds() {
    GuideEngine engine;
    engine.setChannels(lineup(6));
    engine.setSize(490, 172, 1);
    engine.setData(payload(0, 6, 0, 120, 0, true, 120));
    engine.setCommand(R"({"serial":0,"channel":"0","minute":30,"left":0})");
    engine.focus(true);
    engine.advance(second);
    engine.key(Key::Down, true, second);
    for (int i = 1; i <= 120; ++i) engine.advance(second + i * frameNs);
    auto last = draw(engine);
    CHECK(engine.accessibilityLabel() == "5-30");
    engine.key(Key::Down, false, 3 * second);
    engine.advance(3 * second);
    CHECK(last.firstRail == draw(engine).firstRail);
    engine.key(Key::Right, true, 3 * second);
    for (int i = 1; i <= 120; ++i) engine.advance(3 * second + i * frameNs);
    last = draw(engine);
    CHECK(engine.accessibilityLabel() == "5-90");
    engine.key(Key::Right, false, 5 * second);
    engine.advance(5 * second);
    CHECK(last.firstTick == draw(engine).firstTick && engine.accessibilityLabel() == "5-90");
    std::puts("PASS terminal boundaries and no release jump");
}

void viewportDayAndRestingCaption() {
    using Phase = GuideEngine::NamePhase;
    GuideEngine engine;
    engine.setChannels(lineup(6));
    engine.setSize(690, 304, 1);
    const auto data = payload(0, 6, 0, 360, 0, true, 360);
    constexpr std::string_view days = R"("days":[{"offset":0,"at":0,"label":"Today","shortLabel":"Today"},{"offset":1,"at":7200000,"label":"Tuesday, June 16","shortLabel":"Tomorrow"}],)";
    engine.setData("{" + std::string(days) + "\"nameMotion\":true," + data.substr(1));
    engine.setCommand(R"({"serial":0,"channel":"0","minute":150,"left":100})");
    engine.focus(true);
    engine.advance(second);
    CHECK(draw(engine).dayLabel == "TODAY");
    auto window = eventOf(engine.takeEvents(), Event::Type::Window);
    CHECK(window && window->day == 0);
    CHECK(engine.advanceName(second) == Phase::Waiting);
    CHECK(engine.advanceName(2 * second - 1) == Phase::Waiting);
    CHECK(!engine.advance(2 * second));
    CHECK(engine.advanceName(2 * second) == Phase::Start);
    CHECK(engine.nameCaption() && engine.nameCaption()->name == "Channel");
    CHECK(engine.advanceName(2 * second + 1) == Phase::Resting);
    engine.setData("{" + std::string(days) + "\"nameMotion\":true," + data.substr(1));
    CHECK(engine.advanceName(2 * second + 2) == Phase::Resting);
    engine.restName(2 * second);
    CHECK(engine.advanceName(5 * second - 1) == Phase::Waiting);
    CHECK(engine.advanceName(5 * second) == Phase::Start);
    CHECK(engine.advanceName(5 * second + 1) == Phase::Resting);

    CHECK(engine.key(Key::Right, true, 2 * second));
    for (int i = 1; i <= 85; ++i) {
        const auto now = 2 * second + i * frameNs;
        engine.advance(now);
        CHECK(engine.advanceName(now) == Phase::Idle);
    }
    CHECK(draw(engine).dayLabel == "TUESDAY, JUNE 16");
    window = eventOf(engine.takeEvents(), Event::Type::Window);
    CHECK(window && window->day == 1 && window->timeDirection == Key::Right);
    CHECK(engine.key(Key::Right, false, 4 * second));
    engine.setCommand(R"({"serial":1,"channel":"1","minute":150,"left":100})");
    engine.advance(4 * second);
    CHECK(draw(engine).dayLabel == "TODAY");
    CHECK(engine.advanceName(4 * second) == Phase::Waiting);
    engine.setData("{" + std::string(days) + "\"nameMotion\":false," + data.substr(1));
    engine.advance(5 * second);
    CHECK(engine.advanceName(6 * second) == Phase::Idle);
    CHECK(!engine.nameCaption());

    auto compact = data;
    const auto android = compact.find("\"android\":{");
    CHECK(android != std::string::npos);
    compact.insert(android + std::string_view("\"android\":{").size(), "\"small\":true,");
    engine.setData("{" + std::string(days) + compact.substr(1));
    engine.setCommand(R"({"serial":2,"channel":"1","minute":165,"left":130})");
    engine.advance(7 * second);
    CHECK(draw(engine).dayLabel == "TOMORROW");
    std::puts("PASS viewport ruler and day report during a hold, and the resting caption gate");
}

} // namespace

int main(int argc, char** argv) {
    if (argc == 3 && std::string_view(argv[2]) == "viewport-day-and-caption") {
        viewportDayAndRestingCaption();
        return 0;
    }
    CHECK(argc == 2);
    viewportDayAndRestingCaption();
    capturedPayload(argv[1]);
    channelFailuresReplaceRailProgress();
    logosFollowThePaintRows();
    rowDeltasKeepConfirmedRowsAndTickNatively();
    compactListingsUseViewerTimeAndNativeEpisodeText();
    compactRemainingMinutesUseTheViewerDigits();
    refocusingRetainsTheLiveCursorAndWindow();
    stagedLineupPublishesOnlyWhenItsLastChunkArrives();
    cacheAndNavigation();
    sustainedGlides();
    glidesWaitForListings();
    lineupUpdatesAreAtomic();
    bounds();
}
