#pragma once

#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/ICanvas.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IGraphicsModule.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/graphics/IImage.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/react/IContext.h>
#include <apmf/iface/com/amazon/kepler/uitoolkit/view/IView.h>

#include <apmf/ptr.h>

#include <array>
#include <map>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace vela::native::kepler {

namespace gfx = apmf::iface::com::amazon::kepler::uitoolkit::graphics;
namespace fabric = apmf::iface::com::amazon::kepler::uitoolkit::react;
namespace ui = apmf::iface::com::amazon::kepler::uitoolkit::view;
using Headers = std::vector<std::pair<std::string, std::string>>;

class ArtworkCache {
public:
    explicit ArtworkCache(apmf::View<gfx::IGraphicsModule> graphics, float maxImageDimension = 640);
    void clear();
    void beginRequests();
    void want(std::string_view key, std::string_view uri, std::string_view fit, const Headers* headers = nullptr);
    void emitRequests(apmf::View<ui::IView> view, apmf::View<fabric::IContext> react);
    bool receive(std::string_view key, std::string_view encoded);
    void storeSprite(std::string_view key, std::string_view uri);
    void drawRegion(apmf::View<gfx::ICanvas> canvas, std::string_view key, const gfx::Rect& target, const gfx::Rect& unit);
    std::vector<std::string> takeEvictions();
    void draw(apmf::View<gfx::ICanvas> canvas, float x, float y, float w, float h, float radius, std::string_view key);
    bool has(std::string_view key) const;
    bool unavailable(std::string_view key) const;

private:
    struct Entry {
        std::string uri, fit;
        Headers headers;
        apmf::Ptr<gfx::IImage> image;
        size_t bytes = 0;
        unsigned seen = 0;
        bool loading = false;
        bool failed = false;
    };

    using Entries = std::map<std::string, Entry, std::less<>>;
    void evict(Entries::iterator);
    bool install(Entries::iterator, std::string_view encoded, float maxDimension);
    apmf::Ptr<gfx::IGraphicsModule> graphics_;
    const float maxImageDimension_;
    Entries entries_;
    std::array<Entries::iterator, 48> requests_{};
    size_t wanted_ = 0, loading_ = 0, totalBytes_ = 0;
    unsigned frame_ = 0;
    std::vector<std::string> evicted_;
};

} // namespace vela::native::kepler
