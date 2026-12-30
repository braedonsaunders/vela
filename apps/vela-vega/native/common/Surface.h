#pragma once

#include <cstdint>
#include <string>
#include <string_view>

// Keep the original guide type names for consumers already linking GuideEngine.
namespace vela::guide {

// Colours are packed as 0xRRGGBBAA. Coordinates and text sizes are pixels.
// Text coordinates give the top-left of the layout, not the baseline.
using RGBA = uint32_t;

enum class Key { Up, Down, Left, Right, Select, Back, Menu };
enum class TextAlign { Left, Center, Right };

struct TextStyle {
    float size;
    RGBA rgba;
    std::string_view font;
    TextAlign align = TextAlign::Left;
    int weight = 400;
};

struct DrawSink {
    virtual ~DrawSink() = default;
    virtual void rect(float x, float y, float w, float h, RGBA rgba) = 0;
    virtual void roundRect(float x, float y, float w, float h, float radius,
                           RGBA rgba, float strokeWidth) = 0;
    virtual void line(float x1, float y1, float x2, float y2, RGBA rgba, float width) = 0;
    virtual void text(float x, float y, float maxWidth, TextStyle style, std::string_view value) = 0;
    virtual void textBlock(float x, float y, float width, float, TextStyle style,
                           std::string_view value, int, float) {
        text(x, y, width, style, value);
    }
    virtual void image(float x, float y, float w, float h, float radius, std::string_view key) = 0;
    virtual void pushClip(float x, float y, float w, float h) = 0;
    virtual void popClip() = 0;
};

} // namespace vela::guide

namespace vela::native {

using guide::DrawSink;
using guide::Key;
using guide::RGBA;
using guide::TextAlign;
using guide::TextStyle;

struct HeldKey {
    Key key;
    int64_t started;
    int64_t frame;

    double elapsed(int64_t ns) const noexcept { return static_cast<double>(ns) - started; }
};

// Events shared by the collection and list surfaces. Indices and range ends
// are logical; selection rectangles and scroll metrics are in RN points.
struct Event {
    enum class Type { Applied, Range, ItemFocus, ItemBlur, ItemPress, ItemLongPress,
                      LanePress, ReachEdge, Scroll, Pick, RowFocus, RowMenu, RowAction, Close, Window };
    Type type;
    int64_t generation = 0;
    int64_t sequence = 0;
    std::string lane;
    std::string id;
    std::string action;
    Key direction = Key::Up;
    int index = 0;
    int start = 0;
    int end = 0;
    int first = 0;
    int last = 0;
    float left = 0, top = 0, right = 0, bottom = 0;
    float offset = 0, width = 0, height = 0, contentWidth = 0;
    bool hasRect = false;
};

} // namespace vela::native
