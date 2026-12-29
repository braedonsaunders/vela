#include "SurfaceCanvas.h"

#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ICanvas.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IParagraphStyleBuilder.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IPathBuilder.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ITextLayoutBuilder.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ITextStyleBuilder.h>
#include <apmf/string.h>
#include <apmf/string_view.h>

#include <algorithm>
#include <cmath>
#include <functional>

namespace vela::native::kepler {
using apmf::String;
using apmf::StringView;
using apmf::View;
using namespace gfx;

Color toColor(RGBA rgba) {
    constexpr auto unit = 1.f / 255.f;
    return {((rgba >> 24) & 255u) * unit, ((rgba >> 16) & 255u) * unit,
            ((rgba >> 8) & 255u) * unit, (rgba & 255u) * unit};
}

namespace {
TextAlignment align(TextAlign align) {
    switch (align) {
    case TextAlign::Center: return TextAlignment::CENTER;
    case TextAlign::Right: return TextAlignment::RIGHT;
    case TextAlign::Left: return TextAlignment::LEFT;
    }
    return TextAlignment::LEFT;
}

constexpr size_t maxLayouts = 1024;
}

SurfaceCanvas::SurfaceCanvas(View<IGraphicsModule> graphics, bool logoURLs, float maxImageDimension)
    : artwork(graphics, maxImageDimension), graphics_(graphics), paint_(graphics->makePaint()), logoURLs_(logoURLs) {
    paint_->setAntiAlias(true);
    layouts_.reserve(maxLayouts);
}

void SurfaceCanvas::begin(View<ICanvas> canvas) {
    ++frame_;
    canvas_ = canvas;
    if (logoURLs_) artwork.beginRequests();
}

void SurfaceCanvas::end() {
    canvas_ = nullptr;
    if (layouts_.size() > maxLayouts) {
        for (auto it = layouts_.begin(); it != layouts_.end();) {
            it = frame_ - it->second.frame > 4 ? layouts_.erase(it) : std::next(it);
        }
        while (layouts_.size() > maxLayouts) layouts_.erase(layouts_.begin());
    }
}

void SurfaceCanvas::paint(RGBA rgba, float stroke) {
    paint_->setColor(toColor(rgba));
    paint_->setStyle(stroke > 0 ? PaintStyle::STROKE : PaintStyle::FILL);
    if (stroke > 0) paint_->setStrokeWidth(stroke);
}

void SurfaceCanvas::rect(float x, float y, float w, float h, RGBA rgba) {
    paint(rgba, 0);
    canvas_->drawRect({x, y, x + w, y + h}, paint_);
}

void SurfaceCanvas::roundRect(float x, float y, float w, float h, float radius, RGBA rgba, float stroke) {
    paint(rgba, stroke);
    const Point corner{radius, radius};
    canvas_->drawRRect({{x, y, x + w, y + h}, corner, corner, corner, corner}, paint_);
}

void SurfaceCanvas::line(float x1, float y1, float x2, float y2, RGBA rgba, float width) {
    if (x1 == x2) {
        rect(x1 - width / 2, std::min(y1, y2), width, std::abs(y2 - y1), rgba);
    } else if (y1 == y2) {
        rect(std::min(x1, x2), y1 - width / 2, std::abs(x2 - x1), width, rgba);
    } else {
        const auto path = graphics_->makePathBuilder();
        path->moveTo({x1, y1});
        path->lineTo({x2, y2});
        paint(rgba, width);
        canvas_->drawPath(path->build(), paint_);
    }
}

void SurfaceCanvas::text(float x, float y, float width, TextStyle style, std::string_view text) {
    textBlock(x, y, width, 0, style, text, 1, 0);
}

void SurfaceCanvas::textBlock(float x, float y, float width, float height, TextStyle style,
                              std::string_view text, int lines, float lineHeight) {
    if (const auto layout = textLayout(width, style, text, lines, lineHeight)) {
        drawText(layout, x, y, width, height);
    }
}

apmf::Ptr<ITextLayout> SurfaceCanvas::textLayout(float width, TextStyle style, std::string_view text,
                                                 int lines, float lineHeight) {
    if (text.empty() || width < 1 || style.size <= 0) return nullptr;
    const int columns = static_cast<int>(width);
    size_t hash = std::hash<std::string_view>{}(text);
    for (const size_t part : {std::hash<std::string_view>{}(style.font), size_t(columns),
                              std::hash<float>{}(style.size), size_t(style.rgba),
                              size_t(style.align), size_t(style.weight), size_t(lines), std::hash<float>{}(lineHeight)}) {
        hash = hash * 31 + part;
    }
    const auto candidates = layouts_.equal_range(hash);
    for (auto it = candidates.first; it != candidates.second; ++it) {
        auto& cached = it->second;
        if (cached.text == text && cached.font == style.font && cached.width == columns &&
            cached.style.size == style.size && cached.style.rgba == style.rgba &&
            cached.style.align == style.align && cached.style.weight == style.weight &&
            cached.lines == lines && cached.lineHeight == lineHeight) {
            cached.frame = frame_;
            return cached.value;
        }
    }

    const auto ink = graphics_->makeTextStyleBuilder();
    ink->fontSize(style.size);
    ink->color(toColor(style.rgba));
    if (lineHeight > 0) ink->lineHeight(lineHeight / style.size);
    // The SDK declares FontWidth::NORMAL as 5 but the ARMv7 stub does not export it.
    ink->fontStyle(graphics_->makeFontStyle({static_cast<uint32_t>(style.weight)}, {5}, FontSlant::UPRIGHT));
    if (!style.font.empty()) ink->fontFamilies({String(StringView(style.font.data(), style.font.size()))});

    const auto paragraph = graphics_->makeParagraphStyleBuilder();
    paragraph->maxLines(lines);
    paragraph->ellipsis("…");
    paragraph->textAlignment(align(style.align));
    const auto attributed = graphics_->makeAttributedText(StringView(text.data(), text.size()), {});
    const auto builder = graphics_->makeTextLayoutBuilder(static_cast<float>(columns), attributed);
    builder->textStyle(ink->build());
    builder->paragraphStyle(paragraph->build());
    auto layout = builder->build();
    const std::string font(style.font);
    style.font = {};
    layouts_.emplace(hash, Layout{std::string(text), font, style, columns, lines, lineHeight, frame_, layout});
    return layout;
}

void SurfaceCanvas::drawText(View<ITextLayout> layout, float x, float y, float width, float height) {
    if (height > 0) pushClip(x, y, width, height);
    layout->draw(canvas_, {x, y});
    if (height > 0) popClip();
}

void SurfaceCanvas::image(float x, float y, float w, float h, float radius, std::string_view key) {
    if (logoURLs_) artwork.want(key, key, "contain");
    artwork.draw(canvas_, x, y, w, h, radius, key);
}

void SurfaceCanvas::pushRotation(float x, float y, float degrees) {
    canvas_->save();
    canvas_->rotateDegrees(degrees, {x, y});
}

void SurfaceCanvas::popRotation() {
    canvas_->restore();
}

void SurfaceCanvas::pushClip(float x, float y, float w, float h) {
    canvas_->save();
    canvas_->clipRect({x, y, x + w, y + h});
}

void SurfaceCanvas::popClip() {
    canvas_->restore();
}
}
