#include "../CollectionEngine.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <sstream>

using namespace vela::collection;
using vela::native::RGBA;
using vela::native::TextStyle;

namespace {

bool measuring = false;
size_t allocations = 0;

void* allocate(size_t bytes) {
    if (measuring) ++allocations;
    if (auto* p = std::malloc(bytes ? bytes : 1)) return p;
    throw std::bad_alloc();
}

} // namespace

void* operator new(size_t bytes) { return allocate(bytes); }
void* operator new[](size_t bytes) { return allocate(bytes); }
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
constexpr int64_t frame = second / 60;
constexpr RGBA missing = 0x213243ff;
constexpr RGBA loaded = 0x294159ff;
constexpr RGBA outline = 0x00ffaaff;
constexpr RGBA progress = 0x30c050ff;

struct Sink final : DrawSink, PaintExtras {
    int clips = 0, placeholders = 0, cards = 0, outlines = 0, pictures = 0, badges = 0, headings = 0, icons = 0, gradients = 0;
    int chapter = 0, progressBars = 0, drawCalls = 0, favourite = 0, check = 0;
    int rotations = 0, rotationDepth = 0, shadowsSeen = 0;
    float tagA = 0, tagB = 0, angle = 0;
    float left = 1e6, top = 1e6, viewportWidth = 0, viewportHeight = 0;
    int visibleTiles = 0;
    std::string_view imageKey, label;
    void shape(float x, float y, float w, float h, RGBA colour) {
        ++drawCalls;
        if (colour == missing && h >= 70) ++placeholders;
        if (colour == loaded && h >= 70) ++cards;
        if (colour == missing || colour == loaded) {
            if (h >= 70 && x < viewportWidth && y < viewportHeight && x + w > 0 && y + h > 0) ++visibleTiles;
            top = std::min(top, y);
            left = std::min(left, x);
        }
        if (colour == outline) ++outlines;
        if (colour == progress && h > 0) ++progressBars;
    }
    void rect(float x, float y, float w, float h, RGBA colour) override { shape(x, y, w, h, colour); }
    void roundRect(float x, float y, float w, float h, float, RGBA colour, float) override { shape(x, y, w, h, colour); }
    void line(float, float, float, float, RGBA, float) override { ++drawCalls; }
    void text(float, float y, float, TextStyle, std::string_view text) override {
        ++drawCalls;
        badges += text == "NEW";
        headings += text == "Featured" || text == "Continue watching";
        chapter += text == "Chapters";
        favourite += text == "★" || text == "♥";
        check += text == "✓";
        if (text == "Tag A") tagA = y;
        if (text == "Tag B") tagB = y;
        if (text.substr(0, 5) == "Title") label = text;
    }
    void textBlock(float x, float y, float w, float, TextStyle style, std::string_view label, int lines, float) override {
        CHECK(lines > 0);
        text(x, y, w, style, label);
    }
    void pushRotation(float, float, float degrees) override { ++rotations; ++rotationDepth; angle = degrees; }
    void popRotation() override { --rotationDepth; }
    void shadows(float, float, float, float, float, float, const Shadow* values, size_t count) override {
        CHECK(count == 2 && values[0].blur == 5 && values[1].inset);
        ++shadowsSeen;
    }
    void icon(float, float, float, float, RGBA, std::string_view box, std::string_view path, bool, bool) override {
        CHECK(box == "0 0 24 24" && !path.empty());
        ++icons;
    }
    void gradient(float, float, float, float, float, std::string_view css, float) override {
        CHECK(css.substr(0, 15) == "linear-gradient");
        ++gradients;
    }
    void image(float, float, float, float, float, std::string_view key) override {
        ++pictures;
        imageKey = key;
    }
    void pushClip(float, float, float w, float h) override {
        if (clips++ == 0) { viewportWidth = w; viewportHeight = h; }
    }
    void popClip() override { --clips; CHECK(clips >= 0); }
};

Sink draw(CollectionEngine& engine, bool rich = false) {
    Sink sink;
    if (rich) engine.draw(sink, sink);
    else engine.draw(sink);
    CHECK(sink.clips == 0);
    return sink;
}

std::optional<Event> event(const std::vector<Event>& events, Event::Type type) {
    const auto it = std::find_if(events.begin(), events.end(), [=](const Event& event) { return event.type == type; });
    return it == events.end() ? std::nullopt : std::optional<Event>(*it);
}

// Matches CollectionPatch produced by the skin's retained patch transport.
std::string patch(int seq, std::string_view lane, int first, int end, bool decorated = false) {
    std::ostringstream json;
    json << "[{\"generation\":1,\"sequence\":" << seq << ",\"pages\":[{\"lane\":\"" << lane
         << "\",\"start\":" << first << ",\"cards\":[";
    for (int i = first; i < end; ++i) {
        if (i != first) json << ',';
        json << "{\"id\":\"title-" << i << "\",\"label\":\"Title " << i << "\",\"rest\":["
             << R"({"parent":-1,"kind":"box","style":{"width":"100%","height":"100%","backgroundColor":"#294159","borderRadius":8}})"
             << R"(,{"parent":0,"kind":"text","text":"Title )" << i
             << R"(","lines":2,"style":{"position":"absolute","left":5,"bottom":6,"width":"90%","fontSize":12}})";
        if (decorated) {
            json << R"(,{"parent":0,"kind":"image","uri":"poster/)" << i
                 << R"(","fit":"contain","headers":{"Example":"Fixture"},"inset":3,"style":{"width":"100%","height":"75%","borderRadius":4}})"
                 << R"(,{"parent":0,"kind":"box","style":{"position":"absolute","left":5,"bottom":2,"width":"75%","height":3,"backgroundColor":"#30c050"}})"
                 << R"(,{"parent":0,"kind":"text","text":"NEW","style":{"position":"absolute","top":7,"right":5,"fontSize":10}})"
                 << R"(,{"parent":0,"kind":"icon","paths":["M 0 0 L 6 6"],"style":{"width":10,"height":10}})"
                 << R"css(,{"parent":0,"kind":"box","style":{"position":"absolute","width":5,"height":5,"backgroundImage":"linear-gradient(#000,#fff)"}})css";
        }
        json << R"(],"focused":[{"parent":-1,"kind":"box","style":{"width":"100%","height":"100%","backgroundColor":"#294159","outlineColor":"#00ffaa","outlineWidth":2}}]})";
    }
    json << "]}]}]";
    return json.str();
}

void shelves() {
    CollectionEngine engine;
    engine.setSize(640, 350, 1);
    engine.setPatches(patch(1, "hero", 0, 13, true));
    engine.setLayout(R"({"generation":1,"mode":"rows","lanes":[
        {"id":"hero","total":40,"cardWidth":120,"cardHeight":100,"columnGap":10,"rowGap":15,
          "leading":10,"trailing":10,"tracks":[{"width":130,"height":100},{"width":110,"height":96}],
          "heading":{"text":"Featured","height":28,"style":{"fontSize":17},"pressable":true}},
        {"id":"next","total":40,"cardWidth":120,"cardHeight":100,"columnGap":10,"rowGap":15,
          "heading":{"text":"Continue watching","height":28,"style":{"fontSize":17}}}
      ],"placeholder":{"backgroundColor":"#213243"}})");
    engine.setPatches(patch(2, "next", 0, 18, true));
    engine.setCommand(R"({"generation":1,"serial":1,"lane":"hero","index":10})");
    engine.focus(true);
    CHECK(engine.advance(second));
    const auto eventLog = engine.takeEvents();
    const auto ack = event(eventLog, Event::Type::Applied);
    CHECK(ack && ack->sequence == 2);
    CHECK(event(eventLog, Event::Type::Range));
    const auto focus = event(eventLog, Event::Type::ItemFocus);
    CHECK(focus && focus->lane == "hero" && focus->index == 10);
    CHECK(engine.accessibilityLabel() == "Title 10");
    auto before = draw(engine, true);
    CHECK(before.headings == 2 && before.outlines == 1);
    CHECK(before.badges > 0 && before.icons > 0 && before.gradients > 0 && before.progressBars > 0);
    ImageRequest requests[64];
    const auto n = engine.imageRequests(requests, std::size(requests));
    CHECK(n > 0 && n <= 48 && requests[0].headers && requests[0].headers->size() == 1 && requests[0].fit == "contain");
    const auto firstPicture = std::string(requests[0].key);
    const auto firstUri = std::string(requests[0].uri);
    CHECK(firstUri == "poster/6");
    CHECK(before.pictures == 0);
    engine.setImageReady(firstPicture, true);
    CHECK(draw(engine).pictures >= 1);
    engine.setImageReady(firstPicture, false);
    CHECK(draw(engine).pictures == 0);

    engine.key(Key::Down, true, second + 1);
    engine.key(Key::Down, false, second + 50000000);
    engine.advance(second + 60000000);
    auto down = event(engine.takeEvents(), Event::Type::ItemFocus);
    CHECK(down && down->lane == "next" && down->index == 0);
    engine.key(Key::Up, true, second + 70000000);
    engine.key(Key::Up, false, second + 80000000);
    engine.advance(second + 90000000);
    CHECK(engine.accessibilityLabel() == "Title 10");
    CHECK(engine.imageRequests(requests, std::size(requests)) > 0 && requests[0].uri == firstUri);

    engine.key(Key::Select, true, second + 100000000);
    engine.advance(2 * second);
    engine.key(Key::Select, false, 2 * second + 1);
    const auto pressed = engine.takeEvents();
    const auto menu = event(pressed, Event::Type::ItemLongPress);
    CHECK(menu && menu->id == "title-10" && menu->hasRect && !event(pressed, Event::Type::ItemPress));

    engine.setCommand(R"({"generation":1,"serial":2,"lane":"hero","index":0})");
    engine.key(Key::Left, true, 3 * second);
    engine.key(Key::Left, false, 3 * second + 1);
    CHECK(engine.accessibilityLabel() == "Featured");
    engine.key(Key::Select, true, 3 * second + 2);
    engine.key(Key::Select, false, 3 * second + 3);
    CHECK(event(engine.takeEvents(), Event::Type::LanePress));
    engine.setHeaderHeight(80);
    CHECK(engine.key(Key::Up, true, 4 * second));
    CHECK(engine.key(Key::Up, true, 4 * second + 1));
    CHECK(event(engine.takeEvents(), Event::Type::ReachEdge));
    CHECK(engine.takeEvents().empty());
    CHECK(engine.headerOffset() == 0);
    std::puts("PASS shelves, section rail, rendering, image readiness, actions and edge");
}

void menus() {
    CollectionEngine engine;
    engine.setListOptions(R"({"initialFocus":"second","selected":"first","trap":true,"fontScale":1,
        "hasRowMenu":true,"observeFocus":true,"observeWindow":true,"dismissible":true,"bottomPadding":30,"toTop":0})");
    engine.setListPalette(R"({"height":48,"ink":-1,"accent":"#30c050","focus":"#294159","focusEdge":"#00ffaa",
        "padding":8,"imageWidth":28,"imageHeight":28,"check":"leading"})");
    engine.setListUpdates(R"({"base":3,"generation":4,"updates":[{"index":2,"row":{"id":"second",
        "title":"Window override","kind":"choice","image":"p/2","marked":true,"progress":0.4,"label":"Accessible override"}}]})");
    engine.setListData(R"({"generation":3,"rows":[{"id":"section","title":"Chapters","kind":"heading"},
        {"id":"first","title":"Original","checked":true},{"id":"second","title":"Second","kind":"choice"},
        {"id":"skip","title":"Disabled","disabled":true},{"id":"last","title":"Last"}]})");
    engine.setSize(480, 192, 1);
    engine.focus(true);
    engine.advance(second);
    CHECK(engine.accessibilityLabel() == "Accessible override");
    const auto probe = draw(engine);
    CHECK(probe.chapter == 1 && probe.check == 1 && probe.favourite == 1 && probe.progressBars > 0);
    CHECK(probe.outlines == 1);
    const auto events = engine.takeEvents();
    const auto focus = event(events, Event::Type::RowFocus);
    const auto window = event(events, Event::Type::Window);
    CHECK(focus && focus->index == 2 && window && window->first == 0 && window->last == 3 && window->height == 192);
    engine.key(Key::Down, true, second + 1);
    engine.key(Key::Down, false, second + 10000000);
    engine.advance(second + 20000000);
    CHECK(engine.accessibilityLabel() == "Last");
    engine.key(Key::Select, true, second + 30000000);
    engine.key(Key::Select, false, second + 40000000);
    const auto picked = event(engine.takeEvents(), Event::Type::Pick);
    CHECK(picked && picked->id == "last");
    engine.key(Key::Menu, true, second + 50000000);
    engine.key(Key::Menu, false, second + 60000000);
    CHECK(event(engine.takeEvents(), Event::Type::RowMenu));
    engine.key(Key::Back, true, second + 70000000);
    engine.key(Key::Back, false, second + 80000000);
    CHECK(event(engine.takeEvents(), Event::Type::Close));
    engine.setListUpdates(R"({"base":3,"generation":5,"updates":[]})");
    engine.setListUpdates(R"({"base":3,"generation":4,"updates":[{"index":2,"row":{"id":"second","title":"Stale"}}]})");
    engine.key(Key::Up, true, second + 90000000);
    engine.key(Key::Up, false, second + 100000000);
    CHECK(engine.accessibilityLabel() == "Second");
    std::puts("PASS list lineup, complete patches, focus, headings, disabled rows and menu events");
}

void wrappedCardPaint() {
    CollectionEngine engine;
    engine.setSize(400, 250, 1);
    engine.setLayout(R"({"generation":1,"mode":"grid","lanes":[{"id":"grid","total":1,"cardWidth":100,"cardHeight":100}]})");
    engine.setPatches(R"paint([{"generation":1,"sequence":1,"pages":[{"lane":"grid","start":0,"cards":[
        {"id":"card","label":"Card","rest":[
            {"kind":"box","parent":-1,"style":{"width":"100%","height":"100%","flexDirection":"row","flexWrap":"wrap",
                "rowGap":4,"boxShadow":"1px 2px 5px #000, inset 2px 2px 3px #fff","transform":[{"rotate":"15deg"}]}},
            {"kind":"text","parent":0,"text":"Tag A","style":{"width":70,"height":12}},
            {"kind":"text","parent":0,"text":"Tag B","style":{"width":70,"height":12}}
        ]}
    ]}]}])paint");
    const auto result = draw(engine, true);
    CHECK(result.tagB - result.tagA == 16);
    CHECK(result.shadowsSeen == 1 && result.rotations == 1 && result.rotationDepth == 0 && result.angle == 15);
    std::puts("PASS card wrapping, rotation and batched shadow commands");
}

void patchBeforeLane() {
    CollectionEngine engine;
    engine.setSize(640, 300, 1);
    CHECK(!engine.hasEntry());
    engine.setLayout(R"({"generation":1,"mode":"rows","lanes":[{"id":"first","total":3}]})");
    CHECK(engine.hasEntry());
    engine.advance(second);
    engine.takeEvents();
    engine.setCommand(R"({"generation":1,"serial":1,"lane":"second","index":0})");
    engine.setPatches(patch(1, "second", 0, 1));
    CHECK(!event(engine.takeEvents(), Event::Type::Applied));
    engine.setLayout(R"({"generation":1,"mode":"rows","lanes":[{"id":"first","total":3},{"id":"second","total":3}]})");
    engine.focus(true);
    engine.advance(second + frame);
    const auto events = engine.takeEvents();
    const auto ack = event(events, Event::Type::Applied);
    const auto focus = event(events, Event::Type::ItemFocus);
    CHECK(ack && ack->sequence == 1 && focus && focus->lane == "second" && focus->id == "title-0");
    std::puts("PASS ordered patches and focus commands arriving before a lane");
}

void shelfGlideWaitsForArtwork() {
    CollectionEngine engine;
    engine.setSize(300, 195, 1);
    engine.setLayout(R"({"generation":1,"mode":"rows","lanes":[
        {"id":"first","total":2,"cardHeight":200,"cardWidth":140},
        {"id":"next","total":2,"cardHeight":200,"cardWidth":140},
        {"id":"last","total":2,"cardHeight":200,"cardWidth":140}]})");
    engine.setPatches(patch(1, "first", 0, 2));
    engine.setPatches(patch(2, "next", 0, 2, true));
    engine.setPatches(patch(3, "last", 0, 2));
    engine.focus(true);
    engine.advance(second);
    std::array<ImageRequest, 48> requests{};
    const auto count = engine.imageRequests(requests.data(), requests.size());
    CHECK(count == 2);
    const std::string first(requests[0].key), secondPoster(requests[1].key);
    engine.key(Key::Down, true, second);
    for (int i = 1; i <= 45; ++i) engine.advance(second + i * frame);
    CHECK(engine.headerOffset() >= -5.01f);
    engine.setImageReady(first, true);
    for (int i = 46; i <= 60; ++i) engine.advance(second + i * frame);
    CHECK(engine.headerOffset() >= -5.01f);
    engine.setImageUnavailable(secondPoster);
    for (int i = 61; i <= 115; ++i) engine.advance(second + i * frame);
    CHECK(engine.headerOffset() < -200.f);
    engine.key(Key::Down, false, 3 * second);
    std::puts("PASS Home waits for approaching posters and resumes the same hold");
}

struct DelayedPages {
    std::array<int, 835> due{};
    std::array<bool, 835> sent{};
    int seq = 1, maxEnd = 0, deliveries = 0;
    std::string lane = "library";

    void pull(CollectionEngine& engine, int now) {
        for (const auto& e : engine.takeEvents()) {
            if (e.type != Event::Type::Range) continue;
            CHECK(e.lane == lane && e.start % 24 == 0);
            maxEnd = std::max(maxEnd, e.end);
            for (int i = e.start / 24; i * 24 < e.end; ++i) {
                if (!sent[i] && !due[i]) due[i] = now + 77; // ~1.28 seconds at 60 Hz.
            }
        }
    }

    void deliver(CollectionEngine& engine, int now) {
        for (int i = 0; i < static_cast<int>(due.size()); ++i) {
            if (due[i] != now) continue;
            engine.setPatches(patch(seq++, lane, i * 24, std::min((i + 1) * 24, 20000)));
            sent[i] = true;
            ++deliveries;
        }
    }
};

void scale(Key key) {
    CollectionEngine engine;
    const bool horizontal = key == Key::Right;
    const std::string layout = std::string(R"({"generation":1,"mode":")") + (horizontal ? "rows" : "grid") +
        R"(","horizontal":)" + (horizontal ? "true" : "false") +
        R"(,"pager":true,"lanes":[{"id":"library","total":20000,"cardWidth":88,"cardHeight":88,
          "columns":8,"rowGap":8,"columnGap":8}],"placeholder":{"backgroundColor":"#213243"}})";
    engine.setSize(768, 480, 1);
    engine.setLayout(layout);
    engine.focus(true);
    engine.advance(second);
    CHECK(engine.accessibilityLabel().empty());
    auto previous = draw(engine);
    CHECK(previous.placeholders > 0 && previous.cards == 0);

    DelayedPages source;
    source.pull(engine, 0);
    const int initialEnd = source.maxEnd;
    engine.key(key, true, second);
    int missingFrames = 0, loadedFrames = 0, worstCalls = 0;
    std::chrono::steady_clock::duration drawTime{};
    for (int i = 1; i <= 300; ++i) {
        source.deliver(engine, i);
        const auto now = second + i * frame;
        const auto before = std::chrono::steady_clock::now();
        measuring = true;
        if (i % 3 == 0) CHECK(engine.key(key, true, now));
        CHECK(engine.advance(now));
        const auto probe = draw(engine);
        std::array<ImageRequest, 48> requests{};
        CHECK(engine.imageRequests(requests.data(), requests.size()) == 0);
        measuring = false;
        drawTime += std::chrono::steady_clock::now() - before;
        CHECK(probe.visibleTiles > 0);
        CHECK(horizontal ? probe.left != previous.left : probe.top != previous.top);
        previous = probe;
        missingFrames += probe.placeholders > 0;
        loadedFrames += probe.cards > 0;
        worstCalls = std::max(worstCalls, probe.drawCalls);
        source.pull(engine, i);
        if (i == 1) CHECK(source.maxEnd > initialEnd);
    }
    CHECK(source.maxEnd > initialEnd && source.deliveries > 0);
    CHECK(missingFrames >= 76 && loadedFrames > 0 && allocations == 0 && worstCalls < 300);
    engine.key(key, false, 6 * second);
    engine.advance(6 * second);
    const auto stopped = draw(engine);
    CHECK(horizontal ? previous.left == stopped.left : previous.top == stopped.top);
    std::printf("PASS 20,000 %s, 300 changing frames, %d placeholder frames, 0 blank frames, 0 frame allocations, %.2f µs/frame\n",
                horizontal ? "shelf titles (Right)" : "grid titles (Down)", missingFrames,
                std::chrono::duration<double, std::micro>(drawTime).count() / 300);
}

} // namespace

int main() {
    shelves();
    menus();
    wrappedCardPaint();
    patchBeforeLane();
    shelfGlideWaitsForArtwork();
    scale(Key::Down);
    scale(Key::Right);
}
