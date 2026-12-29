#include "../ControlsEngine.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>

using namespace vela::controls;
using vela::native::RGBA;
using vela::native::TextStyle;

namespace {
size_t allocations = 0;
bool measuring = false;
void* allocate(size_t bytes) {
    if (measuring) ++allocations;
    if (void* p = std::malloc(bytes ? bytes : 1)) return p;
    throw std::bad_alloc();
}
}

void* operator new(size_t bytes) { return allocate(bytes); }
void* operator new[](size_t bytes) { return allocate(bytes); }
void operator delete(void* value) noexcept { std::free(value); }
void operator delete[](void* value) noexcept { std::free(value); }
void operator delete(void* value, size_t) noexcept { std::free(value); }
void operator delete[](void* value, size_t) noexcept { std::free(value); }

namespace {
#define CHECK(condition) do { \
    if (!(condition)) { \
        std::fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #condition); \
        std::exit(1); \
    } \
} while (false)

constexpr int64_t second = 1000000000;
constexpr int64_t frame = second / 60;
constexpr RGBA ink = 0xffffeeff;

struct Probe final : DrawSink {
    float head = -1;
    int marks = 0, segments = 0, buffers = 0, outlines = 0, plates = 0;
    bool bubble = false, live = false;
    std::array<char, 64> first{};

    void rect(float, float, float w, float, RGBA rgba) override {
        marks += rgba == 0x193452ff && w == 2;
        segments += rgba == 0xffffff44 && w > 2;
        buffers += rgba == 0x443322ff;
    }
    void roundRect(float x, float y, float w, float h, float radius, RGBA rgba, float stroke) override {
        outlines += stroke > 0;
        plates += rgba == ink && w > 22;
        if (rgba == ink && w == h && radius == w / 2 && w <= 20) head = x + w / 2;
        bubble |= rgba == 0x141820ff && y < 0;
    }
    void line(float, float, float, float, RGBA, float) override {}
    void text(float, float y, float, TextStyle, std::string_view value) override {
        live |= value.find("LIVE") != std::string_view::npos;
        if (!first[0] && y >= 0 && !value.empty()) {
            std::copy_n(value.data(), std::min(value.size(), first.size() - 1), first.begin());
        }
    }
    void image(float, float, float, float, float, std::string_view) override {}
    void pushClip(float, float, float, float) override {}
    void popClip() override {}
};

Probe draw(ControlsEngine& engine) {
    Probe value;
    engine.draw(value);
    return value;
}

std::optional<Event> event(const std::vector<Event>& events, Event::Type type) {
    const auto found = std::find_if(events.begin(), events.end(), [=](const Event& e) { return e.type == type; });
    return found == events.end() ? std::nullopt : std::optional<Event>(*found);
}

constexpr std::string_view model = R"({
  "session":"watch-1","source":7,"label":"Playback position","back":10,"forward":15,"marks":[90,120],
  "segments":[[20,30,"#ffffff44"]],"live":false,"liveLabel":"LIVE","barThickness":4,"focusThickness":6,
  "previewWidth":240,"fontSize":14,"font":"Test Sans","trackHeight":30,"labelHeight":19,"thumbRadius":7,
  "strong":"#443322","ink":"#ffffee","accent":"#abcdef","page":"#193452","endsAt":"Ends at {time} ·"
})";

constexpr std::string_view clock = R"({
  "session":"watch-1","source":7,"seek":0,"position":60,"duration":1200,"bufferStart":40,"bufferEnd":150,
  "speed":1,"moving":true,"wallTime":1798416000,"zoneMinutes":0
})";

void load(ControlsEngine& engine) {
    engine.setSize(1200, 49, 1);
    engine.setModel(model);
    engine.focus(true, second);
    CHECK(engine.accessibilityLabel() == "Playback position");
    CHECK(draw(engine).head < 0);
    engine.setClock(clock, second);
    CHECK(engine.advance(second));
    engine.takeEvents();
}

void clockAndScrub() {
    ControlsEngine engine(Part::Timeline);
    load(engine);
    const auto p = draw(engine);
    CHECK(p.head == 60 && p.marks == 2 && p.segments == 1 && p.buffers == 1);
    CHECK(std::string_view(p.first.data()) == "1:00");
    engine.advance(2 * second);
    CHECK(draw(engine).head == 61 && std::string_view(draw(engine).first.data()) == "1:01");
    CHECK(engine.needsFrame(2 * second));
    engine.advance(4 * second);
    const float stopped = draw(engine).head;
    CHECK(!engine.needsFrame(4 * second));
    engine.advance(5 * second);
    CHECK(draw(engine).head == stopped);

    CHECK(!engine.key(Key::Down, true, 5 * second));
    CHECK(engine.key(Key::Right, true, 5 * second));
    const auto opened = event(engine.takeEvents(), Event::Type::Preview);
    CHECK(opened && opened->session == "watch-1" && opened->source == 7);
    auto previous = draw(engine).head;
    auto cost = std::chrono::steady_clock::duration{};
    for (int i = 1; i <= 300; ++i) {
        const auto before = std::chrono::steady_clock::now();
        measuring = true;
        if (i % 3 == 0) CHECK(engine.key(Key::Right, true, 5 * second + i * frame));
        CHECK(engine.advance(5 * second + i * frame));
        const auto position = draw(engine);
        CHECK(position.head > previous && position.bubble);
        previous = position.head;
        measuring = false;
        cost += std::chrono::steady_clock::now() - before;
        CHECK(engine.takeEvents().empty());
    }
    CHECK(engine.key(Key::Right, false, 10 * second));
    CHECK(std::abs(draw(engine).head - previous) < .01);
    engine.advance(10 * second + 121000000);
    const auto request = event(engine.takeEvents(), Event::Type::Preview);
    CHECK(request && request->request != opened->request && request->seconds && *request->seconds > 300);
    const auto sheet = [&](int request, int source) {
        return std::string("{\"session\":\"watch-1\",\"source\":") + std::to_string(source) +
            ",\"request\":" + std::to_string(request) +
            R"(,"uri":"data:image/jpeg;base64,abc=","columns":5,"rows":4,"column":3,"row":2,"width":160,"height":90})";
    };
    engine.setPreview(sheet(opened->request, 7));
    engine.setPreview(sheet(request->request, 8));
    CHECK(!engine.sprite());
    engine.setPreview(sheet(request->request, 7));
    const auto sprite = engine.sprite();
    CHECK(sprite && sprite->width == 240 && sprite->height == 135 && sprite->y < 0);
    CHECK(sprite->left == .6f && sprite->top == .5f && sprite->right == .8f && sprite->bottom == .75f);
    CHECK(std::abs(sprite->x + sprite->width / 2 - previous) < .01);
    engine.advance(10 * second + 650000000);
    const auto finished = engine.takeEvents();
    const auto commit = event(finished, Event::Type::Commit);
    const auto clear = event(finished, Event::Type::Preview);
    CHECK(commit && commit->seconds && std::abs(*commit->seconds - *request->seconds) < .01);
    CHECK(clear && !clear->seconds && !engine.sprite());
    CHECK(std::abs(draw(engine).head - previous) < .01);
    engine.setClock(clock, 10 * second + 700000000);
    CHECK(std::abs(draw(engine).head - previous) < .01);
    engine.setClock(R"({"session":"watch-1","source":7,"seek":1,"position":702,"duration":1200})", 11 * second);
    CHECK(draw(engine).head == 702 && !engine.needsFrame(11 * second));
    engine.key(Key::Left, true, 11 * second);
    engine.takeEvents();
    previous = draw(engine).head;
    for (int i = 1; i <= 300; ++i) {
        const auto before = std::chrono::steady_clock::now();
        measuring = true;
        CHECK(engine.advance(11 * second + i * frame));
        const auto position = draw(engine);
        CHECK(position.head < previous && position.bubble);
        previous = position.head;
        measuring = false;
        cost += std::chrono::steady_clock::now() - before;
        CHECK(engine.takeEvents().empty());
    }
    engine.key(Key::Left, false, 16 * second);
    CHECK(std::abs(draw(engine).head - previous) < .01);
    engine.setClock(R"({"session":"watch-1","source":6,"unavailable":true})", 16 * second);
    CHECK(std::abs(draw(engine).head - previous) < .01);
    engine.setClock(R"({"session":"watch-1","source":7,"unavailable":true})", 16 * second);
    CHECK(draw(engine).head < 0);
    CHECK(allocations == 0);
    std::printf("PASS native clock, chapters, sprite crop and 600 changing held Left/Right frames at 60 Hz, 0 allocations, %.2f µs/frame\n",
                std::chrono::duration<double, std::micro>(cost).count() / 600);
}

void edges() {
    ControlsEngine engine(Part::Timeline);
    load(engine);
    engine.key(Key::Left, true, second);
    engine.key(Key::Left, false, second + 50000000);
    CHECK(draw(engine).head == 50);
    engine.advance(second + 699000000);
    CHECK(!event(engine.takeEvents(), Event::Type::Commit));
    engine.advance(second + 700000000);
    CHECK(event(engine.takeEvents(), Event::Type::Commit)->seconds == 50);
    engine.setModel(R"({"session":"next","source":8,"label":"Playback position","ink":"#ffffee"})");
    engine.setClock(clock, 2 * second);
    CHECK(draw(engine).head < 0);
    engine.setClock(R"({"session":"next","source":8,"seek":3,"position":90,"duration":1200})", 3 * second);
    engine.setRtl(true);
    CHECK(draw(engine).head == 1110);
    engine.activate(3 * second);
    engine.key(Key::Right, true, 3 * second);
    engine.key(Key::Right, false, 3 * second + 50000000);
    engine.advance(4 * second);
    CHECK(!event(engine.takeEvents(), Event::Type::Commit));
    CHECK(engine.key(Key::Back, true, 4 * second));
    CHECK(engine.key(Key::Back, false, 4 * second + 1));
    CHECK(draw(engine).head == 1110 && !event(engine.takeEvents(), Event::Type::Commit));

    engine.setModel(R"({"session":"live","source":9,"live":true,"liveLabel":"LIVE","wallOffset":1798416000,"ink":"#ffffee"})");
    engine.setRtl(false);
    engine.setClock(R"({"session":"live","source":9,"seek":0,"position":1040,"liveStart":1000,"liveEdge":1120})", 5 * second);
    CHECK(std::abs(draw(engine).head - 400) < .01 && draw(engine).live);
    CHECK(engine.pointer(.75, Event::Phase::Begin, 5 * second));
    CHECK(engine.pointer(.8, Event::Phase::End, 5 * second + frame));
    const auto events = engine.takeEvents();
    CHECK(event(events, Event::Type::Commit)->seconds == 1096);
    CHECK(std::count_if(events.begin(), events.end(), [](const Event& e) { return e.type == Event::Type::Preview; }) == 2);
    CHECK(!engine.sprite());
    std::puts("PASS exact taps, explicit grab/cancel, RTL, live bounds and stale-source rejection");
}

void buttonAndVolume() {
    ControlsEngine button(Part::Button);
    button.setSize(52, 52, 1);
    button.setModel(R"({"id":"player-play","label":"Play","ink":"#ffffee","face":46,"radius":9,"tv":true,"tooltip":true})");
    button.focus(true, second);
    CHECK(button.filledFace() && draw(button).plates == 1 && draw(button).outlines == 1);
    CHECK(!button.key(Key::Up, true, second) && !button.key(Key::Right, true, second));
    CHECK(!button.wantsTooltip(second) && button.wantsTooltip(2 * second));
    CHECK(button.key(Key::Select, true, second));
    CHECK(button.key(Key::Select, true, second + 1));
    CHECK(button.key(Key::Select, false, second + 2));
    CHECK(event(button.takeEvents(), Event::Type::Press)->id == "player-play");
    CHECK(button.takeEvents().empty());
    button.focus(false, 3 * second);
    button.setModel(R"({"id":"player-play","label":"Play","disabled":true})");
    button.activate(3 * second);
    CHECK(!event(button.takeEvents(), Event::Type::Press));

    ControlsEngine volume(Part::Volume);
    volume.setSize(100, 20, 1);
    volume.setModel(R"({"level":0.5,"track":4,"knob":12,"label":"Volume","ink":"#ffffee","trackColor":"#aabbcc"})");
    volume.focus(true, second);
    volume.takeEvents();
    CHECK(draw(volume).head == 50);
    CHECK(volume.pointer(.25, Event::Phase::Begin, second));
    CHECK(volume.pointer(.75, Event::Phase::Move, second + frame));
    CHECK(draw(volume).head == 75);
    CHECK(volume.pointer(.8, Event::Phase::End, second + 2 * frame));
    const auto events = volume.takeEvents();
    CHECK(events.size() == 2 && events[0].phase == Event::Phase::Begin && events[1].phase == Event::Phase::End);
    CHECK(std::abs(events[1].value - .8) < .0001);
    volume.setRtl(true);
    CHECK(std::abs(draw(volume).head - 20) < .0001);
    std::puts("PASS native button focus and press edges, volume redraw and commit edges");
}
}

int main() {
    clockAndScrub();
    edges();
    buttonAndVolume();
}
