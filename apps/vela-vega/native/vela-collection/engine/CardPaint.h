#pragma once

#include "CollectionEngine.h"
#include "../../common/Colour.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <optional>
#include <cmath>
#include <functional>
#include <limits>
#include <set>
#include <utility>

namespace vela::collection::detail {

using guide::detail::Json;
using guide::detail::JsonReader;
using native::colour;
using native::RGBA;
using native::TextAlign;
using native::TextStyle;

inline float number(const Json& raw, const char* field, float fallback = 0) {
    return static_cast<float>(std::clamp(raw.get(field).numeric(fallback), -1e6, 1e6));
}

inline int integer(const Json& raw, const char* field, int fallback = 0) {
    return static_cast<int>(std::clamp(raw.get(field).numeric(fallback), -1e7, 1e7));
}

inline int64_t serial(const Json& raw, const char* field, int64_t fallback = -1) {
    return static_cast<int64_t>(std::clamp(raw.get(field).numeric(static_cast<double>(fallback)), -9e15, 9e15));
}

inline float nonnegative(const Json& raw, const char* field, float fallback = 0) {
    return std::max(0.f, number(raw, field, fallback));
}

struct Box {
    float x, y, w, h;

    Box inset(float l, float t, float r, float b) const {
        return {x + l, y + t, std::max(0.f, w - l - r), std::max(0.f, h - t - b)};
    }
};

struct Art {
    std::string key, uri, fit;
    std::vector<std::pair<std::string, std::string>> headers;
};

inline Art artFrom(std::string uri, std::string fit, const Json& headers = {}) {
    Art art;
    art.uri = std::move(uri);
    art.fit = std::move(fit);
    if (art.uri.empty()) return art;
    for (const auto& pair : headers.object) {
        if (pair.second.kind == Json::Kind::String) art.headers.emplace_back(pair.first, pair.second.string);
    }
    std::sort(art.headers.begin(), art.headers.end());
    // Keys identify requests without embedding header values in drawing calls.
    size_t hash = std::hash<std::string>{}(art.fit);
    for (const auto& [name, value] : art.headers) {
        hash ^= std::hash<std::string>{}(name) + 0x9e3779b9 + (hash << 6) + (hash >> 2);
        hash ^= std::hash<std::string>{}(value) + 0x9e3779b9 + (hash << 6) + (hash >> 2);
    }
    art.key = art.uri + "|" + std::to_string(hash);
    return art;
}

using ReadyImages = std::set<std::string, std::less<>>;

struct Canvas {
    DrawSink& sink;
    const ReadyImages& ready;
    float density;
    RGBA placeholder;
    PaintExtras* extras;

    void round(Box b, float r, RGBA colour, float stroke = 0) const {
        if (b.w <= 0 || b.h <= 0 || !(colour & 255)) return;
        if (r <= 0 && stroke <= 0) sink.rect(b.x * density, b.y * density, b.w * density, b.h * density, colour);
        else sink.roundRect(b.x * density, b.y * density, b.w * density, b.h * density,
                            std::clamp(r, 0.f, std::min(b.w, b.h) / 2) * density, colour, stroke * density);
    }

    void clip(Box b) const { sink.pushClip(b.x * density, b.y * density, b.w * density, b.h * density); }

    void text(Box b, TextStyle style, std::string_view value, int lines = 1, float lineHeight = 0) const {
        if (b.w <= 0 || b.h <= 0 || value.empty() || !(style.rgba & 255)) return;
        style.size *= density;
        if (extras) extras->textBlock(b.x * density, b.y * density, b.w * density, b.h * density,
                                      style, value, lines, lineHeight * density);
        else sink.text(b.x * density, b.y * density, b.w * density, style, value);
    }

    bool image(Box b, float r, const Art& image) const {
        if (b.w <= 0 || b.h <= 0 || image.key.empty() || ready.find(image.key) == ready.end()) return false;
        sink.image(b.x * density, b.y * density, b.w * density, b.h * density, r * density, image.key);
        return true;
    }
};

struct Length {
    float value = 0;
    bool specified = false;
    bool percent = false;

    float at(float parent, float fallback = 0) const {
        return specified ? value * (percent ? parent : 1) : fallback;
    }
};

inline Length length(const Json& value) {
    if (value.kind == Json::Kind::Number) {
        return {static_cast<float>(std::clamp(value.number, -1e6, 1e6)), true, false};
    }
    if (!value.string.empty() && value.string.back() == '%') {
        char* end = nullptr;
        const float n = std::strtof(value.string.c_str(), &end);
        if (end == value.string.data() + value.string.size() - 1 && std::isfinite(n)) {
            return {std::clamp(n / 100, -100.f, 100.f), true, true};
        }
    }
    return {};
}

struct Edges {
    Length left, top, right, bottom;
    bool autoLeft = false, autoTop = false, autoRight = false, autoBottom = false;
};

inline Edges edges(const Json& style, const char* base) {
    const std::string key(base);
    auto get = [&](const char* side, const char* axis) -> const Json& {
        const auto& specific = style.get((key + side).c_str());
        const auto& common = style.get((key + axis).c_str());
        return specific.kind != Json::Kind::Null ? specific : common.kind != Json::Kind::Null ? common : style.get(base);
    };
    const auto& left = get("Left", "Horizontal");
    const auto& top = get("Top", "Vertical");
    const auto& right = get("Right", "Horizontal");
    const auto& bottom = get("Bottom", "Vertical");
    return {length(left), length(top), length(right), length(bottom), left.string == "auto",
            top.string == "auto", right.string == "auto", bottom.string == "auto"};
}

enum class Flow { Start, Center, End, Stretch, Between, Around, Evenly };
enum class Kind { Box, Text, Image, Icon };

inline Flow flow(std::string_view value, Flow fallback = Flow::Start) {
    if (value == "center") return Flow::Center;
    if (value == "flex-end" || value == "end") return Flow::End;
    if (value == "flex-start" || value == "start") return Flow::Start;
    if (value == "space-between") return Flow::Between;
    if (value == "space-around") return Flow::Around;
    if (value == "space-evenly") return Flow::Evenly;
    if (value == "stretch") return Flow::Stretch;
    return fallback;
}

inline int weight(const Json& style, const char* key, int fallback = 400) {
    const auto& value = style.get(key);
    if (value.string == "bold") return 700;
    if (value.kind == Json::Kind::Number) return integer(style, key, fallback);
    const auto num = std::strtol(value.string.c_str(), nullptr, 10);
    return num > 0 && num <= 1000 ? static_cast<int>(num) : fallback;
}

struct Lettering {
    std::string font;
    float size = 16, lineHeight = 0;
    RGBA ink = 0xffffffff;
    int weight = 400, lines = 1;
    TextAlign align = TextAlign::Left;
};

inline Lettering lettering(const Json& style, int lines = 1) {
    const auto& align = style.get("textAlign").string;
    return {style.get("fontFamily").string, nonnegative(style, "fontSize", 16), nonnegative(style, "lineHeight"),
            colour(style.get("color"), 0xffffffff), weight(style, "fontWeight"), lines,
            align == "center" ? TextAlign::Center : align == "right" ? TextAlign::Right : TextAlign::Left};
}

inline std::string_view trim(std::string_view value) {
    while (!value.empty() && std::isspace(static_cast<unsigned char>(value.front()))) value.remove_prefix(1);
    while (!value.empty() && std::isspace(static_cast<unsigned char>(value.back()))) value.remove_suffix(1);
    return value;
}

inline std::vector<std::string_view> cssTerms(std::string_view input, bool commas) {
    std::vector<std::string_view> result;
    size_t start = 0;
    int depth = 0;
    for (size_t i = 0; i < input.size(); ++i) {
        const char c = input[i];
        if (c == '(') ++depth;
        if (c == ')') --depth;
        if (depth != 0 || (commas ? c != ',' : !std::isspace(static_cast<unsigned char>(c)))) continue;
        const auto term = trim(input.substr(start, i - start));
        if (!term.empty()) result.push_back(term);
        start = i + 1;
    }
    const auto term = trim(input.substr(start));
    if (!term.empty()) result.push_back(term);
    return result;
}

inline float cssNumber(std::string_view term, float fallback = 0) {
    const std::string copy(term);
    char* end = nullptr;
    const float value = std::strtof(copy.c_str(), &end);
    return end != copy.data() && std::isfinite(value) ? value : fallback;
}

inline std::vector<Shadow> readShadows(std::string_view css) {
    std::vector<Shadow> result;
    for (const auto field : cssTerms(css, true)) {
        Shadow shadow{0, 0, 0, 0, 0x000000ff, false};
        float* sizes[] = {&shadow.dx, &shadow.dy, &shadow.blur, &shadow.spread};
        size_t count = 0;
        for (const auto term : cssTerms(field, false)) {
            if (term == "inset") {
                shadow.inset = true;
            } else if (count < std::size(sizes) && (std::isdigit(static_cast<unsigned char>(term.front())) ||
                       term.front() == '-' || term.front() == '+' || term.front() == '.')) {
                *sizes[count++] = std::clamp(cssNumber(term), -256.f, 256.f);
            } else {
                Json ink;
                ink.string = term;
                shadow.rgba = colour(ink, shadow.rgba);
            }
        }
        if (count >= 2 && result.size() < 8) result.push_back(shadow);
    }
    return result;
}

struct Node {
    Kind kind = Kind::Box;
    std::vector<int> children;
    std::vector<int> paintOrder;
    std::vector<Node> fallback;
    std::vector<std::string> paths;
    std::vector<Shadow> shadows;
    std::string value, gradient, viewBox;
    Art art;
    Length width, height, minWidth, minHeight, maxWidth, maxHeight, basis, left, top, right, bottom, radius;
    Edges padding, margin;
    Box frame{};
    Lettering letters;
    Flow justify = Flow::Start, align = Flow::Stretch, alignContent = Flow::Start;
    std::optional<Flow> alignSelf;
    float aspect = 0, grow = 0, shrink = 0, gap = 0, inset = 0, border = 0, outline = 0, outlineOffset = 0;
    float rotation = 0, crossGap = 0;
    float opacity = 1, scaleX = 1, scaleY = 1, translateX = 0, translateY = 0, z = 0, brightness = 1;
    RGBA fill = 0, borderInk = 0, outlineInk = 0;
    std::array<RGBA, 4> sideInk{};
    std::array<float, 4> sideWidth{};
    bool horizontal = false, reverse = false, absolute = false, clip = false, stroke = false, evenOdd = false;
    bool wrap = false, wrapReverse = false;
};

struct Scene {
    std::vector<Node> nodes;
    bool authoredFocus = false;
};

inline Scene sceneFrom(const Json& raw) {
    Scene scene;
    scene.nodes.reserve(raw.array.size() + 1);
    scene.nodes.emplace_back();
    std::vector<int> parents;
    for (const auto& item : raw.array) {
        const auto& style = item.get("style");
        const auto& kind = item.get("kind").string;
        const int parent = integer(item, "parent", -1);
        // A parent has to precede its children. Invalid layers can be treated as roots.
        parents.push_back(parent >= 0 && parent < static_cast<int>(scene.nodes.size()) - 1 ? parent + 1 : 0);
        Node n;
        n.kind = kind == "text" ? Kind::Text : kind == "image" ? Kind::Image : kind == "icon" ? Kind::Icon : Kind::Box;
        n.value = item.get("text").string;
        if (style.get("textTransform").string == "uppercase") {
            for (auto& c : n.value) if (static_cast<unsigned char>(c) < 128) c = static_cast<char>(std::toupper(c));
        }
        n.letters = lettering(style, std::clamp(integer(item, "lines", 1), 1, 16));
        n.width = length(style.get("width")); n.height = length(style.get("height"));
        n.minWidth = length(style.get("minWidth")); n.minHeight = length(style.get("minHeight"));
        n.maxWidth = length(style.get("maxWidth")); n.maxHeight = length(style.get("maxHeight"));
        n.basis = length(style.get("flexBasis"));
        n.left = length(style.get("left")); n.top = length(style.get("top"));
        n.right = length(style.get("right")); n.bottom = length(style.get("bottom"));
        n.radius = length(style.get("borderRadius"));
        n.padding = edges(style, "padding"); n.margin = edges(style, "margin");
        n.aspect = nonnegative(style, "aspectRatio");
        n.grow = nonnegative(style, "flexGrow"); n.shrink = nonnegative(style, "flexShrink");
        const auto& direction = style.get("flexDirection").string;
        n.horizontal = direction == "row" || direction == "row-reverse";
        n.reverse = direction == "row-reverse" || direction == "column-reverse";
        n.gap = nonnegative(style, n.horizontal ? "columnGap" : "rowGap", nonnegative(style, "gap"));
        n.crossGap = nonnegative(style, n.horizontal ? "rowGap" : "columnGap", nonnegative(style, "gap"));
        n.wrapReverse = style.get("flexWrap").string == "wrap-reverse";
        n.wrap = style.get("flexWrap").string == "wrap" || n.wrapReverse;
        n.alignContent = flow(style.get("alignContent").string);
        n.justify = flow(style.get("justifyContent").string);
        n.align = flow(style.get("alignItems").string, Flow::Stretch);
        const auto& alignSelf = style.get("alignSelf").string;
        if (!alignSelf.empty() && alignSelf != "auto") n.alignSelf = flow(alignSelf);
        n.absolute = style.get("position").string == "absolute";
        n.clip = style.get("overflow").string == "hidden";
        n.opacity = std::clamp(number(style, "opacity", 1), 0.f, 1.f);
        n.z = number(style, "zIndex");
        n.fill = colour(style.get("backgroundColor"), 0);
        n.border = nonnegative(style, "borderWidth");
        n.borderInk = colour(style.get("borderColor"), 0);
        n.outline = nonnegative(style, "outlineWidth");
        n.outlineInk = colour(style.get("outlineColor"), 0);
        n.outlineOffset = number(style, "outlineOffset");
        n.gradient = style.get("backgroundImage").string;
        n.shadows = readShadows(style.get("boxShadow").string);
        for (const auto& transform : style.get("transform").array) {
            n.scaleX *= number(transform, "scaleX", number(transform, "scale", 1));
            n.scaleY *= number(transform, "scaleY", number(transform, "scale", 1));
            n.translateX += number(transform, "translateX");
            n.translateY += number(transform, "translateY");
            const auto angle = std::string_view(transform.get("rotate").string);
            if (!angle.empty()) {
                const auto unit = angle.find_first_of("dtr");
                const auto suffix = unit == std::string_view::npos ? std::string_view{} : angle.substr(unit);
                const float multiplier = suffix == "rad" ? 57.2957795f : suffix == "turn" ? 360.f : 1.f;
                n.rotation += cssNumber(angle) * multiplier;
            }
        }
        const auto filter = std::string_view(style.get("filter").string);
        if (filter.substr(0, 11) == "brightness(") {
            n.brightness = std::clamp(std::strtof(filter.data() + 11, nullptr), 0.f, 1.f);
        }
        static constexpr const char* widths[] = {"borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth"};
        static constexpr const char* colours[] = {"borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor"};
        for (int i = 0; i < 4; ++i) {
            n.sideWidth[i] = nonnegative(style, widths[i]);
            n.sideInk[i] = colour(style.get(colours[i]), n.borderInk);
        }
        if (n.kind == Kind::Image) {
            auto fit = item.get("fit").string;
            n.art = artFrom(item.get("uri").string, fit.empty() ? "cover" : std::move(fit), item.get("headers"));
            n.inset = nonnegative(item, "inset");
            if (!item.get("fallback").array.empty()) n.fallback = sceneFrom(item.get("fallback")).nodes;
        }
        if (n.kind == Kind::Icon) {
            n.stroke = item.get("stroke").flag();
            n.evenOdd = item.get("fillRule").string == "evenodd";
            n.viewBox = item.get("viewBox").string;
            if (n.viewBox.empty()) n.viewBox = "0 0 24 24";
            for (const auto& path : item.get("paths").array) n.paths.push_back(path.string);
        }
        scene.authoredFocus |= (n.outlineInk & 255) && n.outline > 0;
        scene.nodes.push_back(std::move(n));
    }
    for (size_t i = 0; i < parents.size(); ++i) scene.nodes[parents[i]].children.push_back(static_cast<int>(i + 1));
    for (auto& node : scene.nodes) {
        node.paintOrder = node.children;
        std::stable_sort(node.paintOrder.begin(), node.paintOrder.end(), [&](int a, int b) {
            return scene.nodes[a].z < scene.nodes[b].z;
        });
    }
    return scene;
}

struct Extent { float w, h; };

inline Extent preferred(const std::vector<Node>& nodes, int index, Extent room, float fontScale, unsigned depth = 0) {
    if (depth >= 64) return {0, 0};
    const Node& n = nodes[index];
    float w = n.width.at(room.w), h = n.height.at(room.h);
    const float px = n.padding.left.at(room.w) + n.padding.right.at(room.w) + 2 * n.border;
    const float py = n.padding.top.at(room.w) + n.padding.bottom.at(room.w) + 2 * n.border;
    if (n.kind == Kind::Text) {
        const float size = n.letters.size * fontScale;
        const float units = static_cast<float>(std::count_if(n.value.begin(), n.value.end(), [](unsigned char c) {
            return (c & 0xc0) != 0x80;
        }));
        const float desired = units * size * 0.55f;
        if (!n.width.specified) w = std::min(room.w, desired + px);
        if (!n.height.specified) {
            const float lines = std::clamp(std::ceil(desired / std::max(1.f, w - px)), 1.f, static_cast<float>(n.letters.lines));
            h = lines * (n.letters.lineHeight > 0 ? n.letters.lineHeight * fontScale : size * 1.18f) + py;
        }
    } else if (n.aspect > 0) {
        if (n.width.specified && !n.height.specified) h = w / n.aspect;
        if (!n.width.specified && n.height.specified) w = h * n.aspect;
    }
    if (n.kind == Kind::Box && (!n.width.specified || !n.height.specified)) {
        float main = 0, cross = 0, lineWidth = 0, lineHeight = 0;
        int count = 0;
        const Extent available{std::max(0.f, (n.width.specified ? w : room.w) - px),
                               std::max(0.f, (n.height.specified ? h : room.h) - py)};
        const float limit = n.horizontal ? available.w : available.h;
        for (const int child : n.children) {
            const auto& c = nodes[child];
            if (c.absolute) continue;
            auto size = preferred(nodes, child, available, fontScale, depth + 1);
            size.w += c.margin.left.at(room.w) + c.margin.right.at(room.w);
            size.h += c.margin.top.at(room.w) + c.margin.bottom.at(room.w);
            const float itemMain = n.horizontal ? size.w : size.h;
            if (n.wrap && count && lineWidth + n.gap + itemMain > limit) {
                main = std::max(main, lineWidth);
                cross += lineHeight + n.crossGap;
                lineWidth = lineHeight = 0;
                count = 0;
            }
            lineWidth += itemMain + (count++ ? n.gap : 0);
            lineHeight = std::max(lineHeight, n.horizontal ? size.h : size.w);
        }
        main = std::max(main, lineWidth);
        cross += lineHeight;
        if (!n.width.specified && !(n.aspect > 0 && n.height.specified)) w = (n.horizontal ? main : cross) + px;
        if (!n.height.specified && !(n.aspect > 0 && n.width.specified)) h = (n.horizontal ? cross : main) + py;
    }
    return {std::clamp(w, std::max(0.f, n.minWidth.at(room.w)), std::max(std::max(0.f, n.minWidth.at(room.w)), n.maxWidth.at(room.w, 1e6f))),
            std::clamp(h, std::max(0.f, n.minHeight.at(room.h)), std::max(std::max(0.f, n.minHeight.at(room.h)), n.maxHeight.at(room.h, 1e6f)))};
}

inline void layout(std::vector<Node>& nodes, int index, Box frame, bool rtl, float fontScale, unsigned depth = 0) {
    if (depth >= 64) return;
    Node& n = nodes[index];
    n.frame = frame;
    if (!n.fallback.empty()) layout(n.fallback, 0, {0, 0, frame.w, frame.h}, rtl, fontScale, depth + 1);
    const Box content = Box{0, 0, frame.w, frame.h}.inset(n.padding.left.at(frame.w) + n.border,
        n.padding.top.at(frame.w) + n.border, n.padding.right.at(frame.w) + n.border, n.padding.bottom.at(frame.w) + n.border);
    const float available = n.horizontal ? content.w : content.h;
    struct Child { int index; Extent size; float before, after, crossBefore, crossAfter; bool autoBefore, autoAfter; };
    std::vector<Child> normal;
    normal.reserve(n.children.size());
    const bool reverse = n.reverse != (n.horizontal && rtl);
    for (const int child : n.children) {
        Node& c = nodes[child];
        auto size = preferred(nodes, child, {content.w, content.h}, fontScale, depth + 1);
        if (c.absolute) {
            if (!c.width.specified && c.left.specified && c.right.specified) size.w = std::max(0.f, frame.w - c.left.at(frame.w) - c.right.at(frame.w));
            if (!c.height.specified && c.top.specified && c.bottom.specified) size.h = std::max(0.f, frame.h - c.top.at(frame.h) - c.bottom.at(frame.h));
            layout(nodes, child, {c.left.at(frame.w, c.right.specified ? frame.w - c.right.at(frame.w) - size.w : rtl ? frame.w - size.w : 0),
                                  c.top.at(frame.h, c.bottom.specified ? frame.h - c.bottom.at(frame.h) - size.h : 0), size.w, size.h},
                   rtl, fontScale, depth + 1);
            continue;
        }
        const auto& m = c.margin;
        Child entry{child, size, (n.horizontal ? m.left : m.top).at(content.w), (n.horizontal ? m.right : m.bottom).at(content.w),
                    (n.horizontal ? m.top : m.left).at(content.w), (n.horizontal ? m.bottom : m.right).at(content.w),
                    n.horizontal ? m.autoLeft : m.autoTop, n.horizontal ? m.autoRight : m.autoBottom};
        if (reverse) { std::swap(entry.before, entry.after); std::swap(entry.autoBefore, entry.autoAfter); }
        float& main = n.horizontal ? entry.size.w : entry.size.h;
        main = std::max(0.f, c.basis.at(available, main));
        normal.push_back(entry);
    }
    struct Line {
        size_t first = 0, last = 0;
        float used = 0, cross = 0, grow = 0, shrink = 0;
        int autoCount = 0;
    };
    const float crossRoom = n.horizontal ? content.h : content.w;
    std::vector<Line> lines;
    Line line;
    for (size_t i = 0; i < normal.size(); ++i) {
        const auto& child = normal[i];
        const auto& spec = nodes[child.index];
        const float main = n.horizontal ? child.size.w : child.size.h;
        const float span = main + child.before + child.after;
        if (n.wrap && line.last > line.first && line.used + n.gap + span > available) {
            lines.push_back(line);
            line = {};
            line.first = line.last = i;
        }
        line.used += span + (line.last > line.first ? n.gap : 0);
        line.last = i + 1;
        line.cross = std::max(line.cross, (n.horizontal ? child.size.h : child.size.w) + child.crossBefore + child.crossAfter);
        line.grow += spec.grow;
        line.shrink += spec.shrink * main;
        line.autoCount += child.autoBefore + child.autoAfter;
    }
    if (line.last > line.first) lines.push_back(line);
    if (lines.empty()) return;
    if (!n.wrap) lines.front().cross = crossRoom;

    float crossUsed = (lines.size() - 1) * n.crossGap;
    for (const auto& current : lines) crossUsed += current.cross;
    const float crossFree = std::max(0.f, crossRoom - crossUsed);
    const float stretch = n.alignContent == Flow::Stretch ? crossFree / lines.size() : 0;
    const auto spacing = [](Flow mode, float spare, size_t count) -> std::pair<float, float> {
        if (mode == Flow::Center) return {spare / 2, 0};
        if (mode == Flow::End) return {spare, 0};
        if (mode == Flow::Between && count > 1) return {0, spare / (count - 1)};
        if (mode == Flow::Around) return {spare / (2 * count), spare / count};
        if (mode == Flow::Evenly) return {spare / (count + 1), spare / (count + 1)};
        return {0, 0};
    };
    auto [nextLine, lineGap] = spacing(n.alignContent, crossFree, lines.size());
    const bool crossReverse = n.wrapReverse != (!n.horizontal && rtl);
    for (const auto& current : lines) {
        const float free = available - current.used;
        const float spare = free > 0 && current.grow == 0 && current.autoCount == 0 ? free : 0;
        auto [next, between] = spacing(n.justify, spare, current.last - current.first);
        const float autoMargin = current.autoCount > 0 && current.grow == 0 ? std::max(0.f, free) / current.autoCount : 0;
        const float crossSize = current.cross + stretch;
        const float crossOrigin = crossReverse ? crossRoom - nextLine - crossSize : nextLine;
        for (size_t i = current.first; i < current.last; ++i) {
            const auto& child = normal[i];
            const auto& c = nodes[child.index];
            auto size = child.size;
            float& main = n.horizontal ? size.w : size.h;
            float& cross = n.horizontal ? size.h : size.w;
            if (free > 0 && current.grow > 0) main += free * c.grow / current.grow;
            if (free < 0 && current.shrink > 0) main = std::max(0.f, main + free * c.shrink * main / current.shrink);
            Flow align = c.alignSelf.value_or(n.align);
            if (crossReverse) {
                if (align == Flow::Start) align = Flow::End;
                else if (align == Flow::End) align = Flow::Start;
            }
            if (align == Flow::Stretch && !(n.horizontal ? c.height : c.width).specified && c.aspect <= 0) {
                cross = std::max(0.f, crossSize - child.crossBefore - child.crossAfter);
            }
            const float crossSpare = crossSize - cross - child.crossBefore - child.crossAfter;
            const float crossAt = crossOrigin + child.crossBefore + (align == Flow::Center ? crossSpare / 2 : align == Flow::End ? crossSpare : 0);
            next += child.before + (child.autoBefore ? autoMargin : 0);
            const float at = reverse ? available - next - main : next;
            const float dx = c.left.at(frame.w, -c.right.at(frame.w));
            const float dy = c.top.at(frame.h, -c.bottom.at(frame.h));
            layout(nodes, child.index, {content.x + (n.horizontal ? at : crossAt) + dx,
                                          content.y + (n.horizontal ? crossAt : at) + dy, size.w, size.h},
                   rtl, fontScale, depth + 1);
            next += main + child.after + (child.autoAfter ? autoMargin : 0) + n.gap + between;
        }
        nextLine += crossSize + n.crossGap + lineGap;
    }
}

inline RGBA fade(RGBA rgba, float opacity) {
    return (rgba & 0xffffff00) | static_cast<RGBA>(std::clamp(static_cast<float>(rgba & 255) * opacity, 0.f, 255.f));
}

inline void paint(const Canvas& canvas, const std::vector<Node>& nodes, int index, Box origin, float textScale,
                  float opacity = 1, float sx = 1, float sy = 1, unsigned depth = 0) {
    if (depth >= 64) return;
    const auto& n = nodes[index];
    opacity *= n.opacity;
    if (opacity <= 0) return;
    const float scaleX = std::max(0.f, n.scaleX);
    const float scaleY = std::max(0.f, n.scaleY);
    Box box{origin.x + (n.frame.x + n.translateX + n.frame.w * (1 - scaleX) / 2) * sx,
            origin.y + (n.frame.y + n.translateY + n.frame.h * (1 - scaleY) / 2) * sy,
            n.frame.w * sx * scaleX, n.frame.h * sy * scaleY};
    sx *= scaleX;
    sy *= scaleY;
    const float radius = n.radius.percent ? n.radius.at(std::min(box.w, box.h))
        : n.radius.at(0) * std::min(sx, sy);
    const bool rotated = canvas.extras && n.rotation != 0;
    if (rotated) canvas.extras->pushRotation((box.x + box.w / 2) * canvas.density,
                                             (box.y + box.h / 2) * canvas.density, n.rotation);
    canvas.round(box, radius, fade(n.fill, opacity));
    if (canvas.extras && !n.gradient.empty()) {
        canvas.extras->gradient(box.x * canvas.density, box.y * canvas.density, box.w * canvas.density,
                               box.h * canvas.density, radius * canvas.density, n.gradient, opacity);
    }
    if (n.clip) canvas.clip(box);
    if (n.kind == Kind::Image) {
        const float ix = std::min(n.inset * sx, box.w / 2);
        const float iy = std::min(n.inset * sy, box.h / 2);
        const Box image = box.inset(ix, iy, ix, iy);
        if (canvas.image(image, radius, n.art)) {
            if (n.brightness < 1) canvas.round(image, radius, fade(0x000000ff, 1 - n.brightness));
        } else if (!n.fallback.empty()) {
            paint(canvas, n.fallback, 0, box, textScale, opacity, sx, sy, depth + 1);
        } else if (!(n.fill & 255)) {
            canvas.round(image, radius, fade(canvas.placeholder, opacity));
        }
    } else if (n.kind == Kind::Text) {
        const Box label = box.inset(n.padding.left.at(n.frame.w) * sx, n.padding.top.at(n.frame.w) * sy,
                                   n.padding.right.at(n.frame.w) * sx, n.padding.bottom.at(n.frame.w) * sy);
        canvas.text(label, {n.letters.size * textScale * sy, fade(n.letters.ink, opacity), n.letters.font,
                            n.letters.align, n.letters.weight}, n.value, n.letters.lines, n.letters.lineHeight * textScale * sy);
    } else if (n.kind == Kind::Icon && canvas.extras) {
        for (const auto& path : n.paths) canvas.extras->icon(box.x * canvas.density, box.y * canvas.density, box.w * canvas.density,
            box.h * canvas.density, fade(n.letters.ink, opacity), n.viewBox, path, n.stroke, n.evenOdd);
    }
    for (const int child : n.paintOrder) paint(canvas, nodes, child, box, textScale, opacity, sx, sy, depth + 1);
    if (n.clip) canvas.sink.popClip();
    if (canvas.extras && !n.shadows.empty()) canvas.extras->shadows(box.x * canvas.density, box.y * canvas.density,
        box.w * canvas.density, box.h * canvas.density, radius * canvas.density, opacity, n.shadows.data(), n.shadows.size());
    if (n.border > 0) canvas.round(box, radius, fade(n.borderInk, opacity), n.border * std::min(sx, sy));
    const float t = n.sideWidth[0] * sy, r = n.sideWidth[1] * sx, b = n.sideWidth[2] * sy, l = n.sideWidth[3] * sx;
    canvas.round({box.x, box.y, box.w, t}, 0, fade(n.sideInk[0], opacity));
    canvas.round({box.x + box.w - r, box.y, r, box.h}, 0, fade(n.sideInk[1], opacity));
    canvas.round({box.x, box.y + box.h - b, box.w, b}, 0, fade(n.sideInk[2], opacity));
    canvas.round({box.x, box.y, l, box.h}, 0, fade(n.sideInk[3], opacity));
    if (n.outline > 0) {
        const float outset = n.outline / 2 + n.outlineOffset;
        canvas.round(box.inset(-outset, -outset, -outset, -outset), radius + outset,
                     fade(n.outlineInk, opacity), n.outline);
    }
    if (rotated) canvas.extras->popRotation();
}

} // namespace vela::collection::detail
