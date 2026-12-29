#pragma once

#include "../Surface.h"
#include "ArtworkCache.h"

#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsModule.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IPaint.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ITextLayout.h>
#include <apmf/ptr.h>

#include <unordered_map>

namespace vela::native::kepler {

namespace gfx = apmf::iface::com::amazon::kepler::uitoolkit::graphics;

gfx::Color toColor(RGBA rgba);

class SurfaceCanvas : public DrawSink {
public:
    explicit SurfaceCanvas(apmf::View<gfx::IGraphicsModule> graphics, bool logoURLs = false,
                           float maxImageDimension = 640);
    void begin(apmf::View<gfx::ICanvas> canvas);
    void end();

    void rect(float x, float y, float w, float h, RGBA rgba) override;
    void roundRect(float x, float y, float w, float h, float radius, RGBA rgba, float stroke) override;
    void line(float x1, float y1, float x2, float y2, RGBA rgba, float width) override;
    void text(float x, float y, float width, TextStyle style, std::string_view text) override;
    void image(float x, float y, float w, float h, float radius, std::string_view key) override;
    void pushClip(float x, float y, float w, float h) override;
    void popClip() override;
    void textBlock(float x, float y, float width, float height, TextStyle style,
                   std::string_view text, int lines, float lineHeight) override;
    apmf::Ptr<gfx::ITextLayout> textLayout(float width, TextStyle style, std::string_view text,
                                         int lines, float lineHeight);
    void pushRotation(float x, float y, float degrees);
    void popRotation();

    ArtworkCache artwork;

protected:
    void paint(RGBA rgba, float stroke);
    apmf::Ptr<gfx::IGraphicsModule> graphics_;
    apmf::Ptr<gfx::IPaint> paint_;
    apmf::View<gfx::ICanvas> canvas_;

private:
    struct Layout {
        std::string text;
        std::string font;
        TextStyle style;
        int width;
        int lines;
        float lineHeight;
        unsigned frame;
        apmf::Ptr<gfx::ITextLayout> value;
    };

    void drawText(apmf::View<gfx::ITextLayout> layout, float x, float y, float width, float height);
    bool logoURLs_;
    unsigned frame_ = 0;
    std::unordered_multimap<size_t, Layout> layouts_;
};

} // namespace vela::native::kepler
