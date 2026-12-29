#pragma once

#include "../engine/CollectionEngine.h"
#include "../../common/kepler/SurfaceCanvas.h"

#include <apmf/apmf_base.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IDrawableLayerDelegate.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IPath.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IShader.h>

namespace vela::collection::kepler {

namespace gfx = native::kepler::gfx;

struct CollectionDrawing : apmf::ApmfBase<CollectionDrawing, gfx::IDrawableLayerDelegate>,
                           native::kepler::SurfaceCanvas, PaintExtras {
    explicit CollectionDrawing(apmf::View<gfx::IGraphicsModule> graphics);
    void onDraw(apmf::View<gfx::ICanvas> canvas, apmf::View<gfx::IDrawableLayer> layer);
    CollectionEngine engine;

    void textBlock(float x, float y, float width, float height, native::TextStyle style,
                   std::string_view text, int lines, float lineHeight) override;
    void pushRotation(float x, float y, float degrees) override;
    void popRotation() override;
    void icon(float x, float y, float width, float height, native::RGBA colour,
              std::string_view viewBox, std::string_view path, bool stroke, bool evenOdd) override;
    void gradient(float x, float y, float width, float height, float radius,
                  std::string_view css, float opacity) override;
    void shadows(float x, float y, float width, float height, float radius,
                 float opacity, const Shadow* values, size_t count) override;

private:
    struct Gradient {
        apmf::Ptr<gfx::IShader> shader;
        float width = 0, height = 0;
        std::string css;
    };
    struct ShadowImage {
        apmf::Ptr<gfx::IImage> image;
        gfx::SizeI size{};
        int outset = 0;
    };
    std::map<std::string, apmf::Ptr<gfx::IPath>, std::less<>> paths_[2];
    apmf::Ptr<gfx::IPaint> gradientPaint_;
    std::unordered_multimap<size_t, Gradient> gradients_;
    std::unordered_map<size_t, ShadowImage> shadows_;
    size_t shadowBytes_ = 0;
};

} // namespace vela::collection::kepler
