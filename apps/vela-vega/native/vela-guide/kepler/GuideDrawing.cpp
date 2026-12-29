#include "GuideDrawing.h"

#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ICanvas.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ILineMetric.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ITextLayout2.h>
#include <apmf/log.h>

#include <algorithm>
#include <chrono>
#include <cmath>

APMF_DEFINE_LOGGER(VelaGuidePaint, "org.vela.vega.guide.paint");

namespace vela::guide::kepler {

namespace {
int64_t nowNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}
}

GuideDrawing::GuideDrawing(apmf::View<gfx::IGraphicsModule> graphics)
    : canvas(graphics, true, 160) {}

void GuideDrawing::traceInput(int64_t source, int64_t delivery, int64_t deliveryWall, int64_t handled) {
    inputTrace_ = InputTrace{source, delivery, deliveryWall, handled};
}

void GuideDrawing::traceAdvance(int64_t start, int64_t end) {
    if (!inputTrace_) return;
    inputTrace_->advanceStart = start;
    inputTrace_->advanceEnd = end;
}

void GuideDrawing::onDraw(apmf::View<gfx::ICanvas> target, apmf::View<gfx::IDrawableLayer> layer) {
    const auto start = inputTrace_ ? nowNs() : 0;
    const auto size = layer->getSize();
    canvas.begin(target);
    canvas.pushClip(0, 0, size.width, size.height);
    engine.draw(canvas);
    canvas.popClip();
    canvas.end();
    if (inputTrace_) {
        using namespace apmf::log_levels;
        const auto end = nowNs();
        auto& trace = *inputTrace_;
        APMF_LOG(VelaGuidePaint, INFO) << "input=" << trace.source << " delivery=" << trace.delivery
            << " deliveryWall=" << trace.deliveryWall << " keyDone=" << trace.handled << " advanceStart=" << trace.advanceStart
            << " advanceEnd=" << trace.advanceEnd << " paintStart=" << start << " paintEnd=" << end;
        if (++trace.pictures >= 4 || end - trace.delivery > 500000000) inputTrace_.reset();
    }
}

GuideNameDrawing::GuideNameDrawing(apmf::View<gfx::IGraphicsModule> graphics, Part part)
    : part_(part), paint_(part == Part::Text ? nullptr : graphics->makePaint()) {}

void GuideNameDrawing::onDraw(apmf::View<gfx::ICanvas> canvas, apmf::View<gfx::IDrawableLayer> layer) {
    if (part_ == Part::Text) {
        if (text) text->draw(canvas, {0, 0});
        return;
    }
    const auto size = layer->getSize();
    if (part_ == Part::Backing) {
        paint_->setColor(native::kepler::toColor(background));
        canvas->drawRect({0, 0, size.width, size.height}, paint_);
        return;
    }
    constexpr int strips = 8;
    const float step = std::min(8.f, size.width / 4) / strips;
    for (int i = 0; i < strips; ++i) {
        const float outer = i * step, inner = outer + step;
        const auto alpha = static_cast<RGBA>(255 * (strips - i) / (strips + 1));
        paint_->setColor(native::kepler::toColor((background & 0xffffff00) | alpha));
        canvas->drawRect({outer, 0, inner, size.height}, paint_);
        canvas->drawRect({size.width - inner, 0, size.width - outer, size.height}, paint_);
    }
}

void GuideNameOverlay::start(apmf::View<gfx::ILayer> parent, native::kepler::SurfaceCanvas& canvas,
                            const GuideEngine::NameCaption& caption, int64_t now) {
    stop(parent);
    const auto wrapped = canvas.textLayout(caption.width, caption.style, caption.name, 3, caption.lineHeight);
    if (!wrapped) return;
    const auto wrappedMetrics = wrapped.TryQueryInterface<gfx::ITextLayout2>();
    if (!wrappedMetrics || wrappedMetrics->getLineMetrics().size() <= 2) return;
    // Measure the chosen name once at rest with the same typography as its rail cell.
    const auto generousWidth = std::max(caption.width + 1, caption.style.size * caption.name.size());
    const auto full = canvas.textLayout(generousWidth, caption.style, caption.name, 1, caption.lineHeight);
    if (!full) return;
    const auto metrics = full.TryQueryInterface<gfx::ITextLayout2>();
    if (!metrics) return;
    const auto lines = metrics->getLineMetrics();
    if (lines.size() != 1) return;
    const auto ink = lines[0]->getSize();
    if (ink.width <= caption.width || !std::isfinite(ink.width)) return;

    if (!location_) {
        using Part = GuideNameDrawing::Part;
        backing_ = apmf::Ptr<GuideNameDrawing>::Make(graphics_, Part::Backing);
        text_ = apmf::Ptr<GuideNameDrawing>::Make(graphics_, Part::Text);
        fade_ = apmf::Ptr<GuideNameDrawing>::Make(graphics_, Part::Fade);
        backingLayer_ = graphics_->makeDrawableLayer(backing_);
        textLayer_ = graphics_->makeDrawableLayer(text_);
        fadeLayer_ = graphics_->makeDrawableLayer(fade_);
        location_ = graphics_->makeOffsetLayer({0, 0});
        moving_ = graphics_->makeOffsetLayer({0, 0});
        clip_ = graphics_->makeClipRectLayer({0, 0, 1, 1});
        moving_->addChild(textLayer_);
        clip_->addChild(backingLayer_);
        clip_->addChild(moving_);
        clip_->addChild(fadeLayer_);
        location_->addChild(clip_);
    }
    const gfx::Size window{caption.width, caption.height};
    backing_->background = fade_->background = caption.background;
    backingLayer_->setSize(window);
    fadeLayer_->setSize(window);
    text_->text = full;
    const auto textHeight = std::min(caption.height, full->getDimensions().height);
    textLayer_->setSize({std::ceil(ink.width) + 1, textHeight});
    textY_ = (caption.height - textHeight) / 2;
    location_->setOffset({caption.x, caption.y});
    moving_->setOffset({0, textY_});
    clip_->setRect({0, 0, caption.width, caption.height});
    backingLayer_->invalidate();
    textLayer_->invalidate();
    fadeLayer_->invalidate();
    distance_ = ink.width - caption.width;
    travel_ = std::max(0.75, static_cast<double>(distance_ / 32));
    began_ = now;
    attached_ = parent->addChild(location_);
}

bool GuideNameOverlay::advance(apmf::View<gfx::ILayer> parent, int64_t now) {
    if (!attached_) return false;
    constexpr double pause = 0.85;
    const double elapsed = (now - began_) / 1e9;
    if (elapsed >= travel_ * 2 + pause) {
        stop(parent);
        return false;
    }
    const double time = std::clamp(elapsed < travel_ ? elapsed / travel_ : (travel_ * 2 + pause - elapsed) / travel_, 0.0, 1.0);
    const double eased = time * time * (3 - 2 * time);
    moving_->setOffset({static_cast<float>(-distance_ * eased), textY_});
    return true;
}

void GuideNameOverlay::stop(apmf::View<gfx::ILayer> parent) {
    if (!attached_) return;
    parent->removeChild(location_);
    attached_ = false;
}

} // namespace vela::guide::kepler
