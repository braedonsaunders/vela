#include "CollectionDrawing.h"
#include "../engine/CardPaint.h"

#include <apmf/array.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ICanvas2.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsModule2.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IMaskFilter.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ISurface.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IPathBuilder2.h>

namespace vela::collection::kepler {

using namespace gfx;
using apmf::Ptr;
using apmf::View;
using native::kepler::toColor;

namespace {
RRect rounded(Rect rect, float radius) {
    const Point corner{std::max(0.f, radius), std::max(0.f, radius)};
    return {rect, corner, corner, corner, corner};
}

template<class T>
void combine(size_t& hash, const T& part) {
    hash ^= std::hash<T>{}(part) + 0x9e3779b9 + (hash << 6) + (hash >> 2);
}

class Numbers {
public:
    explicit Numbers(std::string_view text) : owned_(text), at_(owned_.c_str()) {}
    char peek() { space(); return *at_; }
    char command() { space(); return *at_ ? *at_++ : 0; }
    bool number(float& value) {
        space();
        char* end = nullptr;
        value = std::strtof(at_, &end);
        if (end == at_ || !std::isfinite(value)) return false;
        at_ = end;
        return true;
    }
    bool flag(float& value) {
        space();
        if (*at_ != '0' && *at_ != '1') return false;
        value = *at_++ - '0';
        return true;
    }
private:
    void space() { while (*at_ == ',' || std::isspace(static_cast<unsigned char>(*at_))) ++at_; }
    std::string owned_;
    const char* at_;
};

Ptr<IPath> pathFrom(View<IGraphicsModule> graphics, std::string_view text, bool evenOdd) {
    Numbers input(text);
    auto path = graphics->makePathBuilder();
    path->setFillType(FillType{static_cast<uint8_t>(evenOdd ? 0 : 1)});
    Point current{}, start{}, previousControl{};
    char op = 0, previous = 0;
    while (input.peek()) {
        if (std::isalpha(static_cast<unsigned char>(input.peek()))) op = input.command();
        if (!op) return nullptr;
        const bool relative = std::islower(static_cast<unsigned char>(op));
        const char command = static_cast<char>(std::toupper(static_cast<unsigned char>(op)));
        const Point base = relative ? current : Point{};
        Point to{}, a{}, b{};
        float rx = 0, ry = 0, angle = 0, large = 0, sweep = 0;
        const auto point = [&](Point& p) {
            if (!input.number(p.x) || !input.number(p.y)) return false;
            p.x += base.x;
            p.y += base.y;
            return true;
        };
        switch (command) {
        case 'M':
            if (!point(to)) return nullptr;
            path->moveTo(to);
            start = current = to;
            op = relative ? 'l' : 'L';
            break;
        case 'L':
            if (!point(to)) return nullptr;
            path->lineTo(to);
            current = to;
            break;
        case 'H':
            if (!input.number(to.x)) return nullptr;
            current.x = to.x + base.x;
            path->lineTo(current);
            break;
        case 'V':
            if (!input.number(to.y)) return nullptr;
            current.y = to.y + base.y;
            path->lineTo(current);
            break;
        case 'C':
            if (!point(a) || !point(b) || !point(to)) return nullptr;
            path->cubicTo(a, b, to);
            previousControl = b;
            current = to;
            break;
        case 'S':
            if (!point(b) || !point(to)) return nullptr;
            a = previous == 'C' || previous == 'S' ? Point{2 * current.x - previousControl.x, 2 * current.y - previousControl.y} : current;
            path->cubicTo(a, b, to);
            previousControl = b;
            current = to;
            break;
        case 'Q':
            if (!point(a) || !point(to)) return nullptr;
            path->quadTo(a, to);
            previousControl = a;
            current = to;
            break;
        case 'T':
            if (!point(to)) return nullptr;
            a = previous == 'Q' || previous == 'T' ? Point{2 * current.x - previousControl.x, 2 * current.y - previousControl.y} : current;
            path->quadTo(a, to);
            previousControl = a;
            current = to;
            break;
        case 'A':
            if (!input.number(rx) || !input.number(ry) || !input.number(angle) ||
                !input.flag(large) || !input.flag(sweep) || !point(to)) return nullptr;
            if (const auto arcs = path.TryQueryInterface<IPathBuilder2>()) {
                arcs->arcTo({std::abs(rx), std::abs(ry)}, angle, ArcSize{static_cast<uint8_t>(large != 0)},
                            sweep ? WindingDirection::CLOCKWISE : WindingDirection::COUNTER_CLOCKWISE, to);
            } else path->lineTo(to);
            current = to;
            break;
        case 'Z':
            path->close();
            current = start;
            op = 0;
            break;
        default:
            return nullptr;
        }
        previous = command;
    }
    return path->build();
}

Ptr<IShader> gradientFrom(View<IGraphicsModule> graphics, float w, float h, std::string_view css) {
    const bool linear = css.substr(0, 16) == "linear-gradient(";
    const bool radial = css.substr(0, 16) == "radial-gradient(";
    if ((!linear && !radial) || css.back() != ')' || w <= 0 || h <= 0) return nullptr;
    const auto parts = detail::cssTerms(css.substr(16, css.size() - 17), true);
    if (parts.size() < 2) return nullptr;
    float angle = 180;
    size_t first = 0;
    const auto axis = parts.front();
    if (axis.substr(0, 3) == "to ") {
        first = 1;
        if (axis == "to top") angle = 0;
        else if (axis == "to right") angle = 90;
        else if (axis == "to left") angle = 270;
        else if (axis == "to bottom right" || axis == "to right bottom") angle = 135;
        else if (axis == "to top right" || axis == "to right top") angle = 45;
        else if (axis == "to top left" || axis == "to left top") angle = 315;
        else if (axis == "to bottom left" || axis == "to left bottom") angle = 225;
    } else if (axis.size() > 3 && axis.substr(axis.size() - 3) == "deg") {
        first = 1;
        angle = detail::cssNumber(axis, 180);
    } else if (radial && (axis.substr(0, 7) == "ellipse" || axis.substr(0, 6) == "circle")) first = 1;
    if (parts.size() - first < 2) return nullptr;
    std::vector<Color> colours;
    std::vector<float> stops;
    for (size_t i = first; i < parts.size(); ++i) {
        const auto tokens = detail::cssTerms(parts[i], false);
        if (tokens.empty()) continue;
        detail::Json ink;
        ink.string = tokens.front();
        colours.push_back(toColor(detail::colour(ink, 0)));
        const float at = tokens.size() > 1 && tokens.back().back() == '%'
            ? detail::cssNumber(tokens.back()) / 100 : static_cast<float>(i - first) / (parts.size() - first - 1);
        stops.push_back(std::clamp(at, 0.f, 1.f));
    }
    if (colours.size() < 2) return nullptr;
    if (stops.front() > 0) { const auto c = colours.front(); stops.insert(stops.begin(), 0); colours.insert(colours.begin(), c); }
    if (stops.back() < 1) { stops.push_back(1); colours.push_back(colours.back()); }
    for (size_t i = 1; i < stops.size(); ++i) stops[i] = std::max(stops[i], stops[i - 1]);
    const apmf::detail::ArrayView<const Color> inks(colours.data(), colours.size());
    const apmf::Array<float> points(stops.begin(), stops.end());
    const Point centre{w / 2, h / 2};
    if (radial) return graphics->makeRadialGradientShader(centre, std::max(w, h) * .65f, inks, TileMode::CLAMP, &points, nullptr);
    const float rad = angle * .01745329252f;
    const float dx = std::sin(rad), dy = -std::cos(rad);
    const float reach = (std::abs(dx) * w + std::abs(dy) * h) / 2;
    return graphics->makeLinearGradientShader({centre.x - dx * reach, centre.y - dy * reach},
        {centre.x + dx * reach, centre.y + dy * reach}, inks, TileMode::CLAMP, &points, nullptr);
}
}

CollectionDrawing::CollectionDrawing(View<IGraphicsModule> graphics)
    : SurfaceCanvas(graphics, false, 480), gradientPaint_(graphics->makePaint()) {
    gradientPaint_->setAntiAlias(true);
}

void CollectionDrawing::onDraw(View<ICanvas> target, View<IDrawableLayer>) {
    begin(target);
    engine.draw(*this, *this);
    end();
}

void CollectionDrawing::textBlock(float x, float y, float width, float height, native::TextStyle style,
                                  std::string_view text, int lines, float lineHeight) {
    SurfaceCanvas::textBlock(x, y, width, height, style, text, lines, lineHeight);
}

void CollectionDrawing::pushRotation(float x, float y, float degrees) { SurfaceCanvas::pushRotation(x, y, degrees); }
void CollectionDrawing::popRotation() { SurfaceCanvas::popRotation(); }

void CollectionDrawing::icon(float x, float y, float w, float h, native::RGBA colour, std::string_view viewBox,
                             std::string_view path, bool stroke, bool evenOdd) {
    auto& cache = paths_[evenOdd];
    auto entry = cache.find(path);
    if (entry == cache.end()) {
        if (cache.size() >= 128) cache.erase(cache.begin());
        entry = cache.emplace(std::string(path), pathFrom(graphics_, path, evenOdd)).first;
    }
    if (!entry->second) return;
    Numbers box(viewBox);
    float left, top, width, height;
    if (!box.number(left) || !box.number(top) || !box.number(width) || !box.number(height) || width <= 0 || height <= 0) return;
    canvas_->save();
    canvas_->translate({x, y});
    canvas_->scale(w / width, h / height);
    canvas_->translate({-left, -top});
    paint(colour, stroke ? 2 : 0);
    canvas_->drawPath(entry->second, paint_);
    canvas_->restore();
}

void CollectionDrawing::gradient(float x, float y, float width, float height, float radius,
                                 std::string_view css, float opacity) {
    size_t hash = std::hash<std::string_view>{}(css);
    combine(hash, width);
    combine(hash, height);
    const auto candidates = gradients_.equal_range(hash);
    auto entry = candidates.first;
    while (entry != candidates.second && (entry->second.width != width || entry->second.height != height ||
            entry->second.css != css)) ++entry;
    if (entry == candidates.second) {
        if (gradients_.size() >= 128) gradients_.erase(gradients_.begin());
        entry = gradients_.emplace(hash, Gradient{gradientFrom(graphics_, width, height, css), width, height, std::string(css)});
    }
    if (!entry->second.shader) return;
    canvas_->save();
    canvas_->translate({x, y});
    // Vega's shader setter expects a shader. The separate paint keeps solid draws shader-free.
    gradientPaint_->setColor(toColor(detail::fade(0xffffffff, opacity)));
    gradientPaint_->setShader(entry->second.shader);
    canvas_->drawRRect(rounded({0, 0, width, height}, radius), gradientPaint_);
    canvas_->restore();
}

void CollectionDrawing::shadows(float x, float y, float w, float h, float radius, float opacity,
                                 const Shadow* values, size_t count) {
    if (w <= 0 || h <= 0 || w > 1024 || h > 1024 || opacity <= 0) return;
    size_t key = 0;
    for (float dimension : {w, h, radius, opacity}) combine(key, dimension);
    float outset = 0;
    bool inset = false;
    for (size_t i = 0; i < count; ++i) {
        const auto& shadow = values[i];
        for (float param : {shadow.dx, shadow.dy, shadow.blur, shadow.spread}) combine(key, param);
        combine(key, shadow.rgba);
        combine(key, shadow.inset);
        inset |= shadow.inset;
        if (!shadow.inset) outset = std::max(outset, std::max(std::abs(shadow.dx), std::abs(shadow.dy)) +
                                            std::max(0.f, shadow.spread) + std::max(0.f, shadow.blur) * 2);
    }
    if (outset <= 0 && !inset) return;
    auto entry = shadows_.find(key);
    if (entry == shadows_.end()) {
        const auto surfaces = graphics_.TryQueryInterface<IGraphicsModule2>();
        if (!surfaces) return;
        const int pad = static_cast<int>(std::ceil(std::min(outset, 128.f)));
        const SizeI size{static_cast<int>(std::ceil(w)) + 2 * pad, static_cast<int>(std::ceil(h)) + 2 * pad};
        auto surface = surfaces->makeSurface(size);
        if (!surface) return;
        auto target = surface->getCanvas();
        const float edge = static_cast<float>(pad);
        const auto solid = graphics_->makePaint();
        const auto blurred = graphics_->makePaint();
        solid->setAntiAlias(true);
        blurred->setAntiAlias(true);
        const auto shadowPaint = [&](const Shadow& shadow) {
            const auto filter = shadow.blur > 0 ? graphics_->makeBlurMaskFilter(shadow.blur / 2, BlurStyle::NORMAL) : nullptr;
            // The SDK expects a real mask filter. Reuse a separate solid paint for unblurred shapes.
            const auto& ink = filter ? blurred : solid;
            if (filter) ink->setMaskFilter(filter);
            ink->setColor(toColor(detail::fade(shadow.rgba, opacity)));
            return ink;
        };
        for (size_t i = count; i > 0; --i) {
            const auto& s = values[i - 1];
            if (s.inset) continue;
            const float spread = s.spread;
            target->drawRRect(rounded({edge + s.dx - spread, edge + s.dy - spread,
                                       edge + s.dx + w + spread, edge + s.dy + h + spread}, radius + spread), shadowPaint(s));
        }
        const auto card = rounded({edge, edge, edge + w, edge + h}, radius);
        solid->setBlendMode(BlendMode::DST_OUT);
        solid->setColor({1, 1, 1, 1});
        target->drawRRect(card, solid);
        if (inset) {
            target->save();
            target->clipRRect(card);
            solid->setBlendMode(BlendMode::SRC_OVER);
            for (size_t i = count; i > 0; --i) {
                const auto& s = values[i - 1];
                if (!s.inset) continue;
                const float reach = std::max(12.f, s.blur * 3 + std::max(std::abs(s.dx), std::abs(s.dy)) + std::abs(s.spread));
                const auto mask = graphics_->makePathBuilder();
                mask->setFillType(FillType{0});
                mask->addRect({edge - reach, edge - reach, edge + w + reach, edge + h + reach}, WindingDirection::CLOCKWISE);
                if (w > 2 * s.spread && h > 2 * s.spread) {
                    mask->addRRect(rounded({edge + s.dx + s.spread, edge + s.dy + s.spread,
                                            edge + s.dx + w - s.spread, edge + s.dy + h - s.spread}, radius - s.spread),
                                  WindingDirection::CLOCKWISE);
                }
                target->drawPath(mask->build(), shadowPaint(s));
            }
            target->restore();
        }
        const auto bytes = static_cast<size_t>(size.width) * size.height * 4;
        while (!shadows_.empty() && (shadows_.size() >= 32 || shadowBytes_ + bytes > 8 * 1024 * 1024)) {
            const auto old = shadows_.begin();
            shadowBytes_ -= static_cast<size_t>(old->second.size.width) * old->second.size.height * 4;
            shadows_.erase(old);
        }
        entry = shadows_.emplace(key, ShadowImage{surface->createSnapshot(), size, pad}).first;
        shadowBytes_ += bytes;
    }
    const auto& shadow = entry->second;
    const float px = x - shadow.outset, py = y - shadow.outset;
    if (const auto target = canvas_.TryQueryInterface<ICanvas2>()) {
        target->drawImageRect(shadow.image, ImageFilterQuality{0},
                              {px, py, px + shadow.size.width, py + shadow.size.height}, nullptr, nullptr);
    }
}

} // namespace vela::collection::kepler
