#include "GuideDrawing.h"

#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayer.h>
#include <apmf/log.h>

#include <chrono>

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

} // namespace vela::guide::kepler
