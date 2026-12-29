#pragma once

#include "../engine/GuideEngine.h"
#include "../../common/kepler/SurfaceCanvas.h"

#include <apmf/apmf_base.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayerDelegate.h>

namespace vela::guide::kepler {

namespace gfx = native::kepler::gfx;

struct GuideDrawing : apmf::ApmfBase<GuideDrawing, gfx::IDrawableLayerDelegate> {
    explicit GuideDrawing(apmf::View<gfx::IGraphicsModule> graphics);
    void onDraw(apmf::View<gfx::ICanvas> canvas, apmf::View<gfx::IDrawableLayer> layer);
    void traceInput(int64_t source, int64_t delivery, int64_t deliveryWall, int64_t handled);
    void traceAdvance(int64_t start, int64_t end);
    GuideEngine engine;
    native::kepler::SurfaceCanvas canvas;

private:
    struct InputTrace {
        int64_t source, delivery, deliveryWall, handled;
        int64_t advanceStart = 0, advanceEnd = 0;
        unsigned pictures = 0;
    };
    std::optional<InputTrace> inputTrace_;
};

} // namespace vela::guide::kepler
