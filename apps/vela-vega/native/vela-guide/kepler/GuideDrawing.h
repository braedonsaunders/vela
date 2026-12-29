#pragma once

#include "../engine/GuideEngine.h"
#include "../../common/kepler/SurfaceCanvas.h"

#include <apmf/apmf_base.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayerDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IClipRectLayer.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IOffsetLayer.h>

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

struct GuideNameDrawing : apmf::ApmfBase<GuideNameDrawing, gfx::IDrawableLayerDelegate> {
    enum class Part { Backing, Text, Fade };
    GuideNameDrawing(apmf::View<gfx::IGraphicsModule> graphics, Part part);
    void onDraw(apmf::View<gfx::ICanvas> canvas, apmf::View<gfx::IDrawableLayer> layer);

    apmf::Ptr<gfx::ITextLayout> text;
    RGBA background = 0;

private:
    Part part_;
    apmf::Ptr<gfx::IPaint> paint_;
};

// The static guide and caption have separate drawable layers. Only the text offset changes on a frame.
class GuideNameOverlay {
public:
    explicit GuideNameOverlay(apmf::View<gfx::IGraphicsModule> graphics) : graphics_(graphics) {}
    void start(apmf::View<gfx::ILayer> parent, native::kepler::SurfaceCanvas& canvas,
               const GuideEngine::NameCaption& caption, int64_t now);
    bool advance(apmf::View<gfx::ILayer> parent, int64_t now);
    void stop(apmf::View<gfx::ILayer> parent);

private:
    apmf::Ptr<gfx::IGraphicsModule> graphics_;
    apmf::Ptr<gfx::IOffsetLayer> location_, moving_;
    apmf::Ptr<gfx::IClipRectLayer> clip_;
    apmf::Ptr<GuideNameDrawing> backing_, text_, fade_;
    apmf::Ptr<gfx::IDrawableLayer> backingLayer_, textLayer_, fadeLayer_;
    int64_t began_ = 0;
    double travel_ = 0;
    float distance_ = 0, textY_ = 0;
    bool attached_ = false;
};


} // namespace vela::guide::kepler
